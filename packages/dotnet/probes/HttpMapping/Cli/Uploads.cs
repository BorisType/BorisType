using System.Security.Cryptography;
using System.Collections.Concurrent;
using System.Text.Json;

namespace BorisType.CliTransport;

internal static class Uploads
{
    private sealed record Entry(string Path, long Size, string? Sha256, string? PreviousSha256);
    private sealed class PublishFailure(string code) : IOException(code);
    private sealed record Upload(long Owner, string Destination, string? Directory, Entry[] Files, string[] Urls, long Size, FileStream Spool)
    {
        internal DateTime LastUse = DateTime.UtcNow;
    }

    private static readonly ConcurrentDictionary<Guid, Upload> Active = new();
    private static readonly Timer Expiry = new(_ => Expire(), null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
    private static readonly StringComparer Paths = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    private static readonly SemaphoreSlim Slots = TransportRelease.Uploads;
    static Uploads() { }

    internal static string Begin(long owner, string destination, JsonElement options, Action<string> checkAccess,
        bool plan = false, CancellationToken cancellation = default)
    {
        string mode = options.GetProperty("kind").GetString() ?? "";
        if (plan && mode != "contents" || mode is not ("file" or "directory" or "contents")) throw new InvalidDataException();
        var name = mode == "contents" ? "" : TransferFiles.Segment(options.GetProperty("name").GetString());
        TransferFiles.CheckAncestors(destination);
        var directory = System.IO.Directory.Exists(destination);
        if (!directory && (mode != "file" && File.Exists(destination) ||
            !System.IO.Directory.Exists(Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(destination)))))
            throw new IOException("Invalid upload destination");
        var target = mode != "contents" && directory ? Path.Combine(destination, name) : destination;
        if (mode == "file" && Path.EndsInDirectorySeparator(target)) throw new IOException("Expected a file");
        checkAccess(target);
        TransferFiles.CheckAncestors(target);
        var manifest = options.GetProperty("files");
        if (manifest.ValueKind != JsonValueKind.Array || manifest.GetArrayLength() > 10000 ||
            mode == "file" && manifest.GetArrayLength() != 1) throw new InvalidDataException("Invalid upload manifest");
        List<Entry> files = [];
        HashSet<string> paths = new(Paths);
        long size = 0;
        foreach (var item in manifest.EnumerateArray())
        {
            string[] parts = (item.GetProperty("relative").GetString() ?? "").Split('/');
            foreach (var part in parts) TransferFiles.Segment(part);
            if (mode != "contents" && parts[0] != name || mode == "file" && parts.Length != 1 ||
                mode == "directory" && parts.Length < 2) throw new InvalidDataException();
            var path = target;
            foreach (var part in parts.Skip(mode == "contents" ? 0 : 1)) path = Path.Combine(path, part);
            if (!paths.Add(path)) throw new InvalidDataException("Duplicate file");
            var bytes = item.GetProperty("size").GetInt64();
            if (bytes < 0 || bytes > 8L * 1024 * 1024 * 1024 - size) throw new InvalidDataException("Upload size limit");
            size += bytes;
            bool hashed = item.TryGetProperty("sha256", out var hash);
            if (hashed != item.TryGetProperty("previousSha256", out var previous) ||
                hashed && (mode != "contents" || plan) || files.Count > 0 && hashed != (files[0].Sha256 != null))
                throw new InvalidDataException("Invalid conditional upload");
            files.Add(new Entry(path, bytes, hashed ? Digest(hash) : null,
                hashed && previous.ValueKind != JsonValueKind.Null ? Digest(previous) : null));
        }
        foreach (var file in files)
        {
            checkAccess(file.Path);
            TransferFiles.CheckAncestors(file.Path);
            if (System.IO.Directory.Exists(file.Path)) throw new IOException("Directory at file destination");
            for (var parent = Path.GetDirectoryName(file.Path); parent != null; parent = Path.GetDirectoryName(parent))
                if (paths.Contains(parent) || File.Exists(parent)) throw new IOException("File at directory destination");
        }

        string[] urls = mode == "contents" ? files.Select(f => new Uri(f.Path).AbsoluteUri).ToArray() : [new Uri(target).AbsoluteUri];
        if (JsonSerializer.SerializeToUtf8Bytes(urls).Length > 8 * 1024 * 1024) throw new InvalidDataException("Upload result size limit");
        if (plan)
        {
            byte[] buffer = new byte[81920];
            return JsonSerializer.Serialize(files.Select(file => Current(file.Path, buffer, cancellation)).ToArray());
        }
        var id = Guid.NewGuid();
        if (!Slots.Wait(0)) throw new IOException("Too many active uploads");
        try
        {
            var streamOptions = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.ReadWrite,
                Share = FileShare.None, Options = OperatingSystem.IsWindows() ? FileOptions.DeleteOnClose : FileOptions.None };
            if (!OperatingSystem.IsWindows()) streamOptions.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            string temporary = Path.Combine(Path.GetTempPath(), "boristype-upload-" + id.ToString("N"));
            var spool = new FileStream(temporary, streamOptions);
            try
            {
                if (!OperatingSystem.IsWindows()) File.Delete(temporary);
                if (!Active.TryAdd(id, new Upload(owner, destination, mode == "file" ? null : target, files.ToArray(), urls, size, spool)))
                    throw new IOException("Transfer already exists");
            }
            catch { spool.Dispose(); throw; }
        }
        catch { Slots.Release(); throw; }
        return JsonSerializer.Serialize(new { id });
    }

    private static (Guid, Upload) Lookup(long owner, string path, JsonElement options)
    {
        if (!options.GetProperty("id").TryGetGuid(out var id) || !Active.TryGetValue(id, out var upload) ||
            upload.Owner != owner || !Paths.Equals(path, upload.Destination)) throw new FileNotFoundException();
        return (id, upload);
    }

    // Begin resolves the actual target once, including a filename appended to
    // an existing directory. Use() checks ownership and liveness again after waiting.
    internal static string[] Targets(long owner, string path, JsonElement options)
    {
        var (_, upload) = Lookup(owner, path, options);
        return upload.Directory != null && !Paths.Equals(upload.Directory, upload.Destination)
            ? [upload.Directory] : upload.Files.Select(f => f.Path).ToArray();
    }

    private static string Use(long owner, string path, JsonElement options, Func<Guid, Upload, string> action)
    {
        var (id, upload) = Lookup(owner, path, options);
        lock (upload)
        {
            if (!Active.ContainsKey(id)) throw new FileNotFoundException();
            upload.LastUse = DateTime.UtcNow;
            return action(id, upload);
        }
    }

    internal static string Append(long owner, string path, JsonElement options) => Use(owner, path, options, (id, upload) =>
    {
        long offset = options.GetProperty("offset").GetInt64();
        if (offset != upload.Spool.Length) throw new IOException("Unexpected upload offset");
        var data = options.GetProperty("data").GetBytesFromBase64();
        if (data.Length is 0 or > TransferFiles.MaxChunk || data.Length > upload.Size - offset) throw new InvalidDataException();
        try { upload.Spool.Write(data); }
        catch { Close(id, upload); throw; }
        return JsonSerializer.Serialize(new { received = offset + data.Length });
    });

    private static string Digest(JsonElement element)
    {
        var value = element.GetString();
        if (value?.Length != 64 || !value.All(char.IsAsciiHexDigitLower)) throw new InvalidDataException("Invalid SHA-256");
        return value;
    }

    private static string? Current(string path, byte[] buffer, CancellationToken cancellation = default)
    {
        cancellation.ThrowIfCancellationRequested();
        TransferFiles.CheckAncestors(path);
        if (TransferFiles.Attributes(path) == null) return null;
        using var input = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        if (!input.CanSeek || input.Length > 8L * 1024 * 1024 * 1024) throw new IOException("Invalid upload target");
        using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        long length = input.Length;
        while (length > 0)
        {
            cancellation.ThrowIfCancellationRequested();
            int count = (int)Math.Min(length, buffer.Length);
            input.ReadExactly(buffer, 0, count);
            digest.AppendData(buffer, 0, count);
            length -= count;
        }
        if (input.ReadByte() != -1) throw new IOException("Target changed while reading");
        return Convert.ToHexStringLower(digest.GetHashAndReset());
    }

    private static void CheckPrevious(Entry file, byte[] buffer)
    {
        if (file.Sha256 != null && Current(file.Path, buffer) != file.PreviousSha256)
            throw new PublishFailure("Conflict");
    }

    internal static string Finish(long owner, string path, JsonElement options) => Use(owner, path, options, (id, upload) =>
    {
        if (upload.Spool.Length != upload.Size) throw new IOException("Incomplete upload");
        int published = 0, failedIndex = 0;
        bool conditional = upload.Files.FirstOrDefault()?.Sha256 != null;
        try
        {
            byte[] buffer = new byte[81920];
            // Check the entire plan under the shared reservation before changing anything.
            if (conditional)
                for (int i = 0; i < upload.Files.Length; i++)
                {
                    failedIndex = i;
                    CheckPrevious(upload.Files[i], buffer);
                }
            failedIndex = 0;
            if (upload.Directory != null)
            {
                TransferFiles.CheckAncestors(upload.Directory);
                Directory.CreateDirectory(upload.Directory);
            }
            upload.Spool.Position = 0;
            foreach (var file in upload.Files)
            {
                failedIndex = published;
                Publish(upload.Spool, file, buffer);
                published++;
            }
            return JsonSerializer.Serialize(upload.Urls);
        }
        catch (Exception e) when (conditional && e is IOException or UnauthorizedAccessException)
        {
            var error = e switch { PublishFailure failure => failure.Message, UnauthorizedAccessException => "AccessDenied", _ => "IoError" };
            return JsonSerializer.Serialize(new { error, published, failedIndex });
        }
        finally { Close(id, upload); }
    });

    private static void Publish(FileStream source, Entry file, byte[] buffer)
    {
        TransferFiles.CheckAncestors(file.Path);
        var parent = Path.GetDirectoryName(file.Path)!;
        Directory.CreateDirectory(parent);
        string staged = Path.Combine(parent, ".boristype-upload-" + Guid.NewGuid().ToString("N"));
        var opts = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None };
        if (!OperatingSystem.IsWindows()) opts.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        using var digest = file.Sha256 == null ? null : IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var output = new FileStream(staged, opts);
        try
        {
            using (output)
            {
                long remaining = file.Size;
                while (remaining > 0)
                {
                    int count = (int)Math.Min(remaining, buffer.Length);
                    source.ReadExactly(buffer, 0, count);
                    digest?.AppendData(buffer, 0, count);
                    output.Write(buffer, 0, count);
                    remaining -= count;
                }
                output.Flush(true);
            }
            if (digest != null && Convert.ToHexStringLower(digest.GetHashAndReset()) != file.Sha256)
                throw new PublishFailure("ContentChanged");
            TransferFiles.CheckAncestors(file.Path);
            CheckPrevious(file, buffer);
            if (!OperatingSystem.IsWindows() && File.Exists(file.Path))
            {
                var mode = File.GetUnixFileMode(file.Path) & ~(UnixFileMode.SetUser | UnixFileMode.SetGroup | UnixFileMode.StickyBit);
                File.SetUnixFileMode(staged, mode);
            }
            File.Move(staged, file.Path, overwrite: file.Sha256 == null || file.PreviousSha256 != null);
        }
        catch { File.Delete(staged); throw; }
    }

    internal static string Cancel(long owner, string path, JsonElement options) =>
        Use(owner, path, options, (id, upload) => { Close(id, upload); return "true"; });

    private static void Close(Guid id, Upload upload)
    {
        if (!Active.TryRemove(id, out _)) return;
        try { upload.Spool.Dispose(); }
        finally { Slots.Release(); }
    }

    private static void Expire()
    {
        foreach (var (id, upload) in Active)
        {
            if (!Monitor.TryEnter(upload)) continue;
            try { if (upload.LastUse < DateTime.UtcNow.AddMinutes(-15) && Active.ContainsKey(id)) Close(id, upload); }
            finally { Monitor.Exit(upload); }
        }
    }
}
