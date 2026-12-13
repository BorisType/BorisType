using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text.Json;
using BorisType.CliLoader;

namespace BorisType.RuntimeBootstrap;

public static class KestrelInstaller
{
    private sealed record Bundle(int Version, Guid BuildId, int LoaderRevision, Guid LoaderBuildId, ArtifactFile[] Files);
    private const string LoaderPrefix = "BorisType.CliLoader.V";
    private const string Launcher = "spxml/component.js";
    private static readonly string[] Fixed = ["package.json", "spxml/component.xml"];
    private static readonly string[] Libraries = ["access.bs", "read-form.bs", "object-types.bs", "object-data-types.bs",
        "custom-field-definitions.bs", "run-agent.bs", "package-operation.bs", "objects.bs", "xquery.bs"];

    // The Datex bridge accepts strings only. File names come from this SDK's closed package layout.
    public static string Stage(string appDirectory, string manifestJson, string payloadJson)
    {
        if (manifestJson.Length > 65536 || payloadJson.Length > 6 * 1024 * 1024) throw new InvalidDataException("Oversized CLI bundle");
        var bundle = JsonSerializer.Deserialize<Bundle>(manifestJson, Wire.Options) ?? throw new InvalidDataException("Invalid CLI bundle");
        var payload = JsonSerializer.Deserialize<Dictionary<string, string>>(payloadJson, Wire.Options)
            ?? throw new InvalidDataException("Missing CLI release data");
        string dll = LoaderPrefix + bundle.LoaderRevision + ".dll";
        var expected = Fixed.Append(Launcher).Append(dll).Append($"release/BorisType.CliTransport.V{bundle.Version}.dll")
            .Concat(Libraries.Select(name => "release/spxml/" + name));
        if (bundle.Version < 1 || bundle.LoaderRevision is < 1 or > 999999 || bundle.BuildId == Guid.Empty ||
            bundle.LoaderBuildId == Guid.Empty || bundle.Files == null || payload.Count != bundle.Files.Length ||
            !bundle.Files.Select(f => f.Path).Order(StringComparer.Ordinal).SequenceEqual(expected.Order(StringComparer.Ordinal)) ||
            bundle.Files.Any(f => f.Bytes is < 1 or > 2097152) || bundle.Files.Sum(f => (long)f.Bytes) > 4194304)
            throw new InvalidDataException("Unexpected CLI release files");

        var components = Path.Combine(Path.GetFullPath(appDirectory), "components");
        var component = Path.Combine(components, "bt_cli_transport_v1");
        ArtifactStore.RejectAncestors(component);
        if (!Directory.Exists(components)) throw new DirectoryNotFoundException("WebSoft components directory missing");
        var working = Path.Combine(components, ".boristype-cli-installer");
        using var guard = new ArtifactStore(working).Lock();
        var scratch = Path.Combine(working, Guid.NewGuid().ToString("N"));
        var transport = new TransportManifest(bundle.Version, bundle.BuildId, bundle.Files
            .Where(f => f.Path.StartsWith("release/", StringComparison.Ordinal))
            .Select(f => new TransportFile(f.Path[8..], f.Bytes, f.Sha256)).ToArray());
        var loader = new LoaderSelection(bundle.LoaderRevision, bundle.LoaderBuildId,
            bundle.Files.Single(f => f.Path == dll).Sha256, bundle.Files.Single(f => f.Path == Launcher).Sha256);
        string directory = Path.Combine("transports", "v" + transport.Version);
        string gateway = Path.Combine("loaders", loader.Revision.ToString());
        Directory.CreateDirectory(scratch);
        try
        {
            foreach (var file in bundle.Files)
            {
                if (!payload.TryGetValue(file.Path, out var encoded)) throw new InvalidDataException("Missing CLI file");
                var bytes = Convert.FromBase64String(encoded);
                if (bytes.Length != file.Bytes || Hash(bytes) != file.Sha256) throw new InvalidDataException("CLI release hash mismatch");
                string relative = file.Path.StartsWith("release/", StringComparison.Ordinal) ? Path.Combine(directory, file.Path[8..])
                    : file.Path == dll ? Path.Combine(gateway, dll) : file.Path;
                Write(Path.Combine(scratch, relative), bytes);
            }
            Write(Path.Combine(scratch, directory, "manifest.json"), JsonSerializer.SerializeToUtf8Bytes(transport, Wire.Options));
            Write(Path.Combine(scratch, "loader.json"), JsonSerializer.SerializeToUtf8Bytes(loader, Wire.Options));
            VerifyLoader(scratch, loader);
            var id = ModuleIdentity.Read(Path.Combine(scratch, directory, transport.AssemblyName + ".dll"));
            if (id.Id != transport.AssemblyName || id.Version != transport.Version + ".0.0" ||
                id.BuildId != transport.BuildId.ToString("D") || id.ApiVersion != 2 || id.TargetFramework != ".NETCoreApp,Version=v9.0")
                throw new InvalidDataException("CLI assembly identity mismatch");

            if (!Directory.Exists(component))
            {
                Directory.Move(scratch, component);
                return Activate(component, transport, loader, true);
            }

            foreach (var path in Fixed)
                if (StartupHash(Path.Combine(component, path)) != bundle.Files.Single(f => f.Path == path).Sha256)
                    throw new InvalidDataException("CLI startup files belong to another installation");
            var launcher = Path.Combine(component, Launcher);
            var installedHash = StartupHash(launcher);
            var selection = Path.Combine(component, "loader.json");
            ArtifactStore.RejectAncestors(selection);
            var selected = File.Exists(selection) ? LoaderSelection.Read(component) : null;
            if (selected != null)
            {
                VerifyLoader(component, selected);
                if (selected.Revision == loader.Revision && selected != loader)
                    throw new InvalidDataException("Conflicting CLI loader build for the same revision");
            }
            // Only known unversioned, released and pre-release launchers can be migrated.
            bool legacy = installedHash is "04f9a1f8a1d7a3db39d880d7c658c95d14783e2b38f2ed6ea23fc0a10729c0d5"
                or "54d44a2e8b68434e71c4e063847ebb9065b31c3b492b4ed81469bc41a4457df8"
                or "03eddb3676faec1ed90835ce34a3d125f0753fdec907acc15f5c43e507112067";
            if ((!legacy && installedHash != selected?.LauncherSha256 && installedHash != loader.LauncherSha256) ||
                selected == null && !legacy || selected?.Revision > loader.Revision && installedHash != selected.LauncherSha256)
                throw new InvalidDataException("Unrecognized CLI startup loader");

            // A pre-loader client has no way to provision the new v1 layout by itself.
            if (selected == null && transport.Version != 1)
                throw new InvalidDataException("Migrate the existing CLI component with the v1 SDK before adding another generation");

            var destination = Path.Combine(component, directory);
            ArtifactStore.RejectAncestors(destination);
            bool exists = Directory.Exists(destination);
            if (exists)
            {
                if (File.Exists(Path.Combine(destination, "disabled"))) throw new InvalidDataException("CLI transport disabled by administrator");
                var found = TransportManifest.Read(destination, transport.Version);
                if (found.BuildId != transport.BuildId || !found.Files.SequenceEqual(transport.Files))
                    throw new InvalidDataException("Conflicting CLI build for the same transport generation");
                found.Verify(destination);
            }

            bool upgrade = selected == null || selected.Revision < loader.Revision;
            if (upgrade)
            {
                var target = Path.Combine(component, gateway);
                ArtifactStore.RejectAncestors(target);
                if (!Directory.Exists(target)) PublishDirectory(scratch, component, gateway);
                else VerifyLoader(component, loader);
            }
            // Publish only a complete generation. An interrupted migration leaves the old launcher and releases intact.
            if (!exists) PublishDirectory(scratch, component, directory);
            if (upgrade) File.Move(Path.Combine(scratch, "loader.json"), selection, true);
            var chosen = upgrade ? loader : selected!;
            bool replace = installedHash != chosen.LauncherSha256;
            if (replace) File.Move(Path.Combine(scratch, Launcher), launcher, true);
            return Activate(component, transport, chosen, !exists || upgrade || replace);
        }
        finally { if (Directory.Exists(scratch)) Directory.Delete(scratch, true); }
    }

    private static void PublishDirectory(string scratch, string root, string relative)
    {
        string target = Path.Combine(root, relative);
        Directory.CreateDirectory(Path.GetDirectoryName(target)!);
        Directory.Move(Path.Combine(scratch, relative), target);
    }

    private static void Write(string path, byte[] bytes)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        stream.Write(bytes);
        stream.Flush(flushToDisk: true);
    }

    private static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

    private static string StartupHash(string path)
    {
        ArtifactStore.RejectAncestors(path);
        if (new FileInfo(path).Length > 65536) throw new InvalidDataException("Invalid CLI startup file");
        return Hash(System.Text.Encoding.UTF8.GetBytes(File.ReadAllText(path).Replace("\r\n", "\n", StringComparison.Ordinal)));
    }

    private static string LoaderPath(string component, LoaderSelection loader) =>
        Path.Combine(component, "loaders", loader.Revision.ToString(), LoaderPrefix + loader.Revision + ".dll");

    private static void VerifyLoader(string component, LoaderSelection loader)
    {
        var path = LoaderPath(component, loader);
        ArtifactStore.RejectAncestors(path);
        if (new FileInfo(path).Length > 2097152 || Hash(File.ReadAllBytes(path)) != loader.Sha256)
            throw new InvalidDataException("Corrupt CLI loader");
        var id = ModuleIdentity.Read(path);
        if (id.Id != LoaderPrefix + loader.Revision || id.ApiVersion != 1 || id.Version != loader.Revision + ".0.0" ||
            id.BuildId != loader.BuildId.ToString("D") || id.TargetFramework != ".NETCoreApp,Version=v9.0")
            throw new InvalidDataException("CLI loader identity mismatch");
    }

    private static string Activate(string component, TransportManifest installed, LoaderSelection loader, bool changed)
    {
        string status = "restart_required";
        var assemblies = AppDomain.CurrentDomain.GetAssemblies();
        if (assemblies.Any(a => a.GetName().Name == "Datex.XHTTP"))
        {
            try
            {
                var resident = assemblies.SingleOrDefault(a => a.GetName().Name?.StartsWith(LoaderPrefix, StringComparison.Ordinal) == true)
                    ?? AssemblyLoadContext.Default.LoadFromAssemblyPath(LoaderPath(component, loader));
                if (resident.ManifestModule.ModuleVersionId == loader.BuildId)
                {
                    var activate = resident.GetType("BorisType.CliLoader.Loader", true)!.GetMethod("Activate")!
                        .CreateDelegate<Func<string, int, string>>();
                    status = activate(component, installed.Version);
                }
            }
            catch (Exception)
            {
                // Unsupported live registration: startup still uses the public mapping API.
                status = "restart_required";
            }
        }
        return JsonSerializer.Serialize(new { status, installedVersion = installed.Version, installedBuildId = installed.BuildId, changed }, Wire.Options);
    }
}
