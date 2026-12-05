using System.Text.Json;

namespace BorisType.CliTransport;

internal static class TransferFiles
{
    internal const int MaxChunk = 4 * 1024 * 1024;

    internal static string Segment(string? value)
    {
        if (string.IsNullOrEmpty(value) || value is "." or ".." || value.IndexOfAny(['/', '\\', '\0']) >= 0 ||
            value.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || Path.IsPathRooted(value))
            throw new InvalidDataException("Invalid file name");
        if (OperatingSystem.IsWindows())
        {
            string stem = value.Split('.')[0].TrimEnd().ToUpperInvariant();
            if (value.EndsWith('.') || value.EndsWith(' ') || stem is "CON" or "PRN" or "AUX" or "NUL" or "CONIN$" or "CONOUT$" ||
                (stem.Length == 4 && (stem.StartsWith("COM", StringComparison.Ordinal) || stem.StartsWith("LPT", StringComparison.Ordinal)) &&
                 "0123456789¹²³".Contains(stem[3])))
                throw new InvalidDataException("Ambiguous file name");
        }
        return value;
    }

    internal static byte[] ReadBounded(string path, int limit)
    {
        TransferFiles.CheckAncestors(path);
        using var stream = File.OpenRead(path);
        if (stream.Length < 1 || stream.Length > limit) throw new InvalidDataException();
        var bytes = new byte[(int)stream.Length];
        stream.ReadExactly(bytes);
        if (stream.ReadByte() != -1) throw new InvalidDataException();
        return bytes;
    }

    // Directory.Exists and File.Exists both return false for some broken links.
    internal static FileAttributes? Attributes(string path)
    {
        try { return File.GetAttributes(path); }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    internal static void CheckAncestors(string path, bool includeLeaf = true)
    {
        for (string? current = includeLeaf ? path : Path.GetDirectoryName(path); current != null; current = Path.GetDirectoryName(current))
            if (Attributes(current) is { } attr && attr.HasFlag(FileAttributes.ReparsePoint))
                throw new UnauthorizedAccessException("Symbolic link in path");
    }

    internal static string DownloadPath(string root, JsonElement options)
    {
        string path = root;
        foreach (var part in options.GetProperty("parts").EnumerateArray())
            path = Path.Combine(path, Segment(part.GetString()));
        return path;
    }

    internal static string Info(string root, JsonElement options)
    {
        var path = DownloadPath(root, options);
        CheckAncestors(path, includeLeaf: false);
        var attributes = File.GetAttributes(path);
        if (attributes.HasFlag(FileAttributes.ReparsePoint)) return """{"kind":"link"}""";
        if (attributes.HasFlag(FileAttributes.Directory))
        {
            var names = Directory.EnumerateFileSystemEntries(path).Select(Path.GetFileName).Take(10001).ToArray();
            if (names.Length > 10000) throw new InvalidDataException("Directory listing limit");
            return JsonSerializer.Serialize(new { kind = "directory", names });
        }
        var file = new FileInfo(path);
        return JsonSerializer.Serialize(new { kind = "file", size = file.Length, modified = file.LastWriteTimeUtc.ToString("O") });
    }

    internal static string Read(string root, JsonElement options)
    {
        var start = options.GetProperty("start").GetInt64();
        var end = options.GetProperty("end").GetInt64();
        if (start < 0 || end <= start || end - start > MaxChunk) throw new InvalidDataException("Invalid range");
        var path = DownloadPath(root, options);
        CheckAncestors(path);
        using var file = File.OpenRead(path);
        if (end > file.Length) throw new EndOfStreamException();
        file.Position = start;
        byte[] chunk = new byte[(int)(end - start)];
        file.ReadExactly(chunk);
        return JsonSerializer.Serialize(new { data = Convert.ToBase64String(chunk) });
    }
}
