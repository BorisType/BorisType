using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace BorisType.RuntimeBootstrap;

/// <summary>Installs the packaged CLI component and attempts to activate its verified release on the answering node.</summary>
public static class KestrelInstaller
{
    private sealed record Manifest(string Version, string BuildId, ArtifactFile[] Files);
    private const string ComponentName = "bt_cli_transport_v1";
    private const string LegacyLoaderHash = "04f9a1f8a1d7a3db39d880d7c658c95d14783e2b38f2ed6ea23fc0a10729c0d5";
    private const string Gateway = "BorisType.CliLoader.V1";
    private const string GatewayFile = "release/" + Gateway + ".dll";
    private const string Loader = "spxml/component.js";
    private static readonly string[] FixedStartupFiles = ["package.json", "spxml/component.xml"];
    private static readonly string[] Libraries = ["access.bs", "read-form.bs", "object-types.bs", "object-data-types.bs",
        "custom-field-definitions.bs", "run-agent.bs", "package-operation.bs", "objects.bs", "xquery.bs"];

    // The public bridge takes only string parameters, as required by the Datex host.
    public static string Stage(string appDirectory, string manifestJson, string payloadJson)
    {
        var requested = Parse(manifestJson);
        if (payloadJson.Length > 6 * 1024 * 1024) throw new InvalidDataException("Oversized CLI release");
        var payload = JsonSerializer.Deserialize<Dictionary<string, string>>(payloadJson, Wire.Options)
            ?? throw new InvalidDataException("Missing CLI release data");
        if (payload.Count != requested.Files.Length) throw new InvalidDataException("Wrong CLI release files");

        string app = Path.GetFullPath(appDirectory);
        string components = Path.Combine(app, "components");
        string component = Path.Combine(components, ComponentName);
        ArtifactStore.RejectAncestors(component);
        if (!Directory.Exists(components)) throw new DirectoryNotFoundException("WebSoft components directory missing");
        // Directory.Move publishes atomically only within the destination filesystem.
        string working = Path.Combine(components, ".boristype-cli-installer");
        using var guard = new ArtifactStore(working).Lock();
        string scratch = Path.Combine(working, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(scratch);
        try
        {
            string prepared = Path.Combine(scratch, "component");
            foreach (var file in requested.Files)
            {
                if (!payload.TryGetValue(file.Path, out var encoded)) throw new InvalidDataException("Missing CLI file");
                byte[] bytes = Convert.FromBase64String(encoded);
                if (bytes.Length != file.Bytes || Hash(bytes) != file.Sha256) throw new InvalidDataException("CLI release hash mismatch");
                string path = Location(prepared, requested, file.Path);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                stream.Write(bytes);
                stream.Flush(flushToDisk: true);
            }
            VerifyRelease(prepared, requested);
            var pointer = Path.Combine(prepared, "active.json");
            WritePointer(pointer, requested);
            if (!Directory.Exists(component))
            {
                Directory.Move(prepared, component);
                return Activate(component, requested, true);
            }

            foreach (var path in FixedStartupFiles)
            {
                var target = Path.Combine(component, path);
                ArtifactStore.RejectAncestors(target);
                if (StartupHash(target) != requested.Files.Single(f => f.Path == path).Sha256)
                    throw new InvalidDataException("Existing CLI component startup files belong to another installation");
            }

            var active = Path.Combine(component, "active.json");
            var loader = Path.Combine(component, Loader);
            ArtifactStore.RejectAncestors(active);
            ArtifactStore.RejectAncestors(loader);
            var installedLoader = StartupHash(loader);
            var requestedLoader = requested.Files.Single(f => f.Path == Loader).Sha256;
            bool hasSelection = File.Exists(active);
            if (hasSelection)
            {
                if (new FileInfo(active).Length > 65536) throw new InvalidDataException("Oversized CLI activation record");
                var selected = Parse(File.ReadAllText(active));
                VerifyRelease(component, selected);
                int comparison = Wire.CompareVersions(selected.Version, requested.Version);
                if (comparison == 0 && (selected.BuildId != requested.BuildId || !selected.Files.SequenceEqual(requested.Files)))
                    throw new InvalidDataException("Conflicting CLI build for the same release version");
                var selectedLoader = selected.Files.Single(f => f.Path == Loader).Sha256;
                if (installedLoader == selectedLoader && comparison >= 0) return Activate(component, selected, false);
                if (comparison > 0 || (installedLoader != selectedLoader && installedLoader != requestedLoader && installedLoader != LegacyLoaderHash))
                    throw new InvalidDataException("Unrecognized CLI startup loader for the selected release");
                // The old unversioned loader does not read active.json. Its initial migration
                // publishes that file first, so an interrupted migration can finish here.
                if (comparison == 0)
                {
                    ReplaceFile(Path.Combine(prepared, Loader), loader);
                    return Activate(component, selected, true);
                }
            }
            else if (installedLoader != LegacyLoaderHash) throw new InvalidDataException("CLI activation record missing");

            string destination = Path.Combine(component, "releases", requested.Version);
            ArtifactStore.RejectAncestors(destination);
            Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
            if (Directory.Exists(destination)) VerifyRelease(component, requested);
            else Directory.Move(Path.Combine(prepared, "releases", requested.Version), destination);
            // Versioned launchers read the stable selection format. Put the new launcher in
            // place before selecting the new release; it can start the old release in between.
            // On retry its hash is known from the candidate, with the old selection still intact.
            if (hasSelection && installedLoader != requestedLoader) ReplaceFile(Path.Combine(prepared, Loader), loader);
            ReplaceFile(pointer, active);
            if (!hasSelection) ReplaceFile(Path.Combine(prepared, Loader), loader);
            return Activate(component, requested, true);
        }
        finally { Directory.Delete(scratch, true); }
    }

    private static Manifest Parse(string json)
    {
        if (json.Length > 65536) throw new InvalidDataException("Oversized CLI manifest");
        var value = JsonSerializer.Deserialize<Manifest>(json, Wire.Options) ?? throw new InvalidDataException("Missing CLI manifest");
        if (value.Version is null || !Regex.IsMatch(value.Version, @"\A(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\z") ||
            !Guid.TryParseExact(value.BuildId, "D", out var mvid) || mvid == Guid.Empty || value.Files is null)
            throw new InvalidDataException("Invalid CLI release identity");
        var expected = FixedStartupFiles.Append(Loader).Concat(Libraries.Select(name => "release/spxml/" + name)).Append("release/" + AssemblyName(value) + ".dll");
        // Published selections up to 2.0.11 contain only the implementation DLL.
        if (Wire.CompareVersions(value.Version, "2.0.12") >= 0) expected = expected.Append(GatewayFile);
        if (!value.Files.Select(f => f.Path).Order(StringComparer.Ordinal).SequenceEqual(expected.Order(StringComparer.Ordinal)) ||
            value.Files.Any(f => f.Bytes is < 1 or > 2097152 || f.Sha256 is null || !Regex.IsMatch(f.Sha256, @"\A[a-f0-9]{64}\z")) ||
            value.Files.Sum(f => (long)f.Bytes) > 4194304) throw new InvalidDataException("Unexpected CLI release files");
        return value;
    }

    private static void VerifyRelease(string component, Manifest release)
    {
        // Only the declared files can participate in assembly or BorisScript lookup.
        string dir = Path.Combine(component, "releases", release.Version);
        ArtifactStore.RejectAncestors(Path.Combine(dir, "spxml"));
        var expected = release.Files.Where(f => f.Path.StartsWith("release/")).Select(f => f.Path["release/".Length..]);
        var found = Directory.EnumerateFileSystemEntries(dir).Where(path => Path.GetFileName(path) != "spxml")
            .Concat(Directory.EnumerateFileSystemEntries(Path.Combine(dir, "spxml"))).Select(path => Path.GetRelativePath(dir, path).Replace('\\','/'));
        if (!found.Order(StringComparer.Ordinal).SequenceEqual(expected.Order(StringComparer.Ordinal)))
            throw new InvalidDataException("Unexpected files in immutable CLI release");
        foreach (var file in release.Files.Where(f => f.Path.StartsWith("release/", StringComparison.Ordinal)))
        {
            string path = Location(component, release, file.Path);
            ArtifactStore.RejectAncestors(path);
            if (new FileInfo(path).Length != file.Bytes || FileHash(path) != file.Sha256) throw new InvalidDataException("Corrupt CLI release");
        }
        if (release.Files.Any(file => file.Path == GatewayFile))
        {
            var gateway = ModuleIdentity.Read(Location(component, release, GatewayFile));
            if (gateway.Id != Gateway || gateway.ApiVersion != 1 || gateway.TargetFramework != ".NETCoreApp,Version=v9.0")
                throw new InvalidDataException("CLI loader identity mismatch");
        }
        var id = ModuleIdentity.Read(Location(component, release, "release/" + AssemblyName(release) + ".dll"));
        if (id.Id != AssemblyName(release) || id.Version != release.Version || id.BuildId != release.BuildId ||
            id.ApiVersion != 2 || id.TargetFramework != ".NETCoreApp,Version=v9.0") throw new InvalidDataException("CLI assembly identity mismatch");
    }

    private static string Location(string component, Manifest release, string path) => path.StartsWith("release/", StringComparison.Ordinal)
        ? Path.Combine(component, "releases", release.Version, path["release/".Length..]) : Path.Combine(component, path);
    private static string AssemblyName(Manifest release) => "BorisType.CliTransport.V" + release.Version;
    private static string Hash(byte[] value) => Convert.ToHexStringLower(SHA256.HashData(value));
    private static string FileHash(string path)
    {
        using var stream = File.OpenRead(path);
        return Convert.ToHexStringLower(SHA256.HashData(stream));
    }
    private static string StartupHash(string path)
    {
        if (new FileInfo(path).Length > 65536) throw new InvalidDataException("Invalid CLI startup file");
        return Hash(System.Text.Encoding.UTF8.GetBytes(File.ReadAllText(path).Replace("\r\n", "\n", StringComparison.Ordinal)));
    }
    private static void ReplaceFile(string source, string target)
    {
        string temporary = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var input = File.OpenRead(source))
            {
                input.CopyTo(file);
                file.Flush(flushToDisk: true);
            }
            File.Move(temporary, target, true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
    private static void WritePointer(string path, Manifest release)
    {
        using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        JsonSerializer.Serialize(stream, release, Wire.Options);
        stream.Flush(flushToDisk: true);
    }

    // Still under the installation lock. A verified selection survives a busy node or an unsupported hot start.
    private static string Activate(string component, Manifest installed, bool changed)
    {
        string status = "restart_required";
        // Offline staging must not load (and on Windows lock) the DLL outside a running XHTTP host.
        var assemblies = AppDomain.CurrentDomain.GetAssemblies();
        if (installed.Files.Any(file => file.Path == GatewayFile) && assemblies.Any(a => a.GetName().Name == "Datex.XHTTP"))
        {
            try
            {
                string path = Location(component, installed, GatewayFile);
                var resident = assemblies.SingleOrDefault(a => a.GetName().Name == Gateway)
                    ?? AssemblyLoadContext.Default.LoadFromAssemblyPath(path);
                if (resident.ManifestModule.ModuleVersionId.ToString("D") == ModuleIdentity.Read(path).BuildId)
                {
                    var activate = resident.GetType("BorisType.CliLoader.Loader", true)!.GetMethod("Activate")!
                        .CreateDelegate<Func<string, string, string, string>>();
                    status = activate(component, installed.Version, installed.BuildId);
                }
            }
            catch (Exception)
            {
                // Startup uses WebSoft's public mapping API and does not depend on the optional live routing adapter.
                status = "restart_required";
            }
        }
        return JsonSerializer.Serialize(new { status, installedVersion = installed.Version, installedBuildId = installed.BuildId, changed }, Wire.Options);
    }
}
