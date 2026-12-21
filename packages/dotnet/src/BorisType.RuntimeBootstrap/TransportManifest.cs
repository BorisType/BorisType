using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace BorisType.CliLoader;

// Shared disk format. Only the loader selection can change. Each transport owns its own immutable manifest.
internal sealed record LoaderSelection(int Revision, Guid BuildId, string Sha256, string LauncherSha256)
{
    internal static LoaderSelection Read(string component)
    {
        var value = TransportManifest.ReadJson<LoaderSelection>(Path.Combine(component, "loader.json"));
        if (value.Revision < 1 || value.BuildId == Guid.Empty) throw new InvalidDataException("Invalid CLI loader selection");
        return value;
    }
}

internal sealed record TransportFile(string Path, int Bytes, string Sha256);

internal sealed record TransportManifest(
    string? TransportId, Guid BuildId, TransportFile[] Files,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Version = null)
{
    [JsonIgnore] internal string AssemblyName => "BorisType.CliTransport." + (TransportId ?? "V" + Version);

    internal static bool IsId(string? key) => key is { Length: 64 } && key.All(char.IsAsciiHexDigitLower);

    internal static bool IsLegacy(string key) =>
        key.StartsWith('v') && int.TryParse(key.AsSpan(1), out int version) && version > 0 && key == "v" + version;

    internal static T ReadJson<T>(string path)
    {
        if (new FileInfo(path) is { LinkTarget: not null } or { Length: > 65536 }) throw new InvalidDataException("Invalid CLI descriptor");
        return JsonSerializer.Deserialize<T>(File.ReadAllText(path), JsonSerializerOptions.Web)
            ?? throw new InvalidDataException("Missing CLI descriptor");
    }

    internal static TransportManifest Read(string directory, string key)
    {
        if (new DirectoryInfo(directory).LinkTarget != null || new DirectoryInfo(Path.GetDirectoryName(directory)!).LinkTarget != null)
            throw new InvalidDataException("Invalid CLI directory");
        var value = ReadJson<TransportManifest>(Path.Combine(directory, "manifest.json"));
        bool matches = value.TransportId != null
            ? value.Version == null && IsId(key) && key == value.TransportId
            : IsLegacy(key) && key == "v" + value.Version;
        if (!matches || value.BuildId == Guid.Empty || value.Files is not { Length: > 0 and <= 32 })
            throw new InvalidDataException("Invalid transport identity");
        return value;
    }

    internal void Verify(string directory, bool disabled = false, bool allowPendingDisable = false)
    {
        var library = Path.Combine(directory, "spxml");
        if (new DirectoryInfo(library).LinkTarget != null) throw new InvalidDataException("Invalid CLI library directory");
        var expected = Files.Select(file => file.Path).ToHashSet(StringComparer.Ordinal);
        string[] rootFiles = ["manifest.json", AssemblyName + ".dll", "spxml"];
        // A handler registered before the marker was created may still load lazily.
        // Inspect the same directory snapshot for the optional control file and all artifacts.
        var actual = Directory.EnumerateFileSystemEntries(directory).Select(Path.GetFileName).ToHashSet();
        if (disabled || allowPendingDisable && actual.Contains("disabled")) rootFiles = [.. rootFiles, "disabled"];
        if (!expected.Contains(AssemblyName + ".dll") || expected.Count != Files.Length ||
            !actual.SetEquals(rootFiles) ||
            !Directory.EnumerateFileSystemEntries(library).Select(path => "spxml/" + Path.GetFileName(path))
                .Append(AssemblyName + ".dll").ToHashSet().SetEquals(expected))
            throw new InvalidDataException("Unexpected files in immutable CLI transport");
        foreach (var file in Files)
        {
            if (file.Path != AssemblyName + ".dll" && !Regex.IsMatch(file.Path, @"\Aspxml/[a-z0-9-]+\.bs\z"))
                throw new InvalidDataException("Invalid CLI artifact path");
            var info = new FileInfo(Path.Combine(directory, file.Path));
            if (info.LinkTarget != null || file.Bytes is < 1 or > 2097152 || info.Length != file.Bytes)
                throw new InvalidDataException("Corrupt CLI release");
            using var stream = info.OpenRead();
            if (Convert.ToHexStringLower(SHA256.HashData(stream)) != file.Sha256)
                throw new InvalidDataException("Corrupt CLI release");
        }
    }
}
