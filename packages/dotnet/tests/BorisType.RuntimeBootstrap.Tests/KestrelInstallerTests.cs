using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using BorisType.RuntimeBootstrap;
using Xunit;

namespace BorisType.RuntimeBootstrap.Tests;

public sealed class KestrelInstallerTests : IDisposable
{
    private readonly string root = Path.Combine(Path.GetTempPath(), "boristype-cli-install-test-" + Guid.NewGuid().ToString("N"));
    private readonly string assets = Path.Combine(AppContext.BaseDirectory, "kestrel");
    private string Component => Path.Combine(root, "components", "bt_cli_transport_v1");
    public KestrelInstallerTests() => Directory.CreateDirectory(Path.Combine(root, "components"));
    public void Dispose() => Directory.Delete(root, true);

    private (JsonObject Manifest, Dictionary<string,string> Payload) Bundle()
    {
        var manifest = JsonNode.Parse(File.ReadAllBytes(Path.Combine(assets, "manifest.json")))!.AsObject();
        var payload = manifest["files"]!.AsArray().ToDictionary(f => (string)f!["path"]!,
            f => Convert.ToBase64String(File.ReadAllBytes(Path.Combine(assets, (string)f!["path"]!))));
        return (manifest, payload);
    }

    private (JsonObject Manifest, Dictionary<string,string> Payload) OlderBundle()
    {
        var (manifest, payload) = Bundle();
        const string oldFileName = "BorisType.CliTransport.V1.0.0.dll";
        const string loader = "spxml/component.js";
        var files = manifest["files"]!.AsArray();
        files.Remove(files.Single(f => (string?)f!["path"] == "release/BorisType.CliLoader.V1.dll"));
        payload.Remove("release/BorisType.CliLoader.V1.dll");
        var assembly = manifest["files"]!.AsArray().Single(f => ((string)f!["path"]!).EndsWith(".dll"))!;
        payload.Remove((string)assembly["path"]!);
        assembly["path"] = "release/" + oldFileName;
        byte[] dll = File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "fixtures/cli-v1", oldFileName));
        using var pe = new PEReader(new MemoryStream(dll));
        var metadata = pe.GetMetadataReader();
        manifest["version"] = "1.0.0";
        manifest["buildId"] = metadata.GetGuid(metadata.GetModuleDefinition().Mvid).ToString("D");
        foreach (var (path, bytes) in new[] { ("release/" + oldFileName, dll), (loader, "// Previous release startup loader"u8.ToArray()) })
        {
            var descriptor = manifest["files"]!.AsArray().Single(f => (string?)f!["path"] == path)!;
            descriptor["bytes"] = bytes.Length;
            descriptor["sha256"] = Convert.ToHexStringLower(SHA256.HashData(bytes));
            payload[path] = Convert.ToBase64String(bytes);
        }
        return (manifest, payload);
    }

    [Fact]
    public void A_current_release_requires_the_loader_even_if_the_payload_matches_the_manifest()
    {
        var (manifest, payload) = Bundle();
        var files = manifest["files"]!.AsArray();
        var loader = files.SingleOrDefault(f => (string?)f!["path"] == "release/BorisType.CliLoader.V1.dll");
        if (loader != null) files.Remove(loader);
        payload.Remove("release/BorisType.CliLoader.V1.dll");
        Assert.Throws<InvalidDataException>(() => Stage(manifest, payload));
        Assert.False(Directory.Exists(Component));
    }

    [Fact]
    public void A_different_assembly_cannot_be_installed_as_the_resident_loader()
    {
        var (manifest, payload) = Bundle();
        var files = manifest["files"]!.AsArray();
        const string path = "release/BorisType.CliLoader.V1.dll";
        var loader = files.Single(f => (string?)f!["path"] == path)!;
        var implementation = files.Single(f => ((string)f!["path"]!).Contains("CliTransport"))!;
        loader["bytes"] = implementation["bytes"]!.DeepClone();
        loader["sha256"] = implementation["sha256"]!.DeepClone();
        payload[path] = payload[(string)implementation["path"]!];
        Assert.Throws<InvalidDataException>(() => Stage(manifest, payload));
        Assert.False(Directory.Exists(Component));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Upgrade_replaces_selected_loader_and_recovers_after_loader_publication(bool interrupted)
    {
        var old = OlderBundle();
        Stage(old.Manifest, old.Payload);
        var next = Bundle();
        var loader = Path.Combine(Component, "spxml/component.js");
        if (interrupted) File.WriteAllBytes(loader, Convert.FromBase64String(next.Payload["spxml/component.js"]));
        using var locked = File.OpenRead(Path.Combine(Component, "releases/1.0.0/BorisType.CliTransport.V1.0.0.dll"));
        Assert.True(Stage(next.Manifest, next.Payload).GetProperty("changed").GetBoolean());
        Assert.Equal(Convert.FromBase64String(next.Payload["spxml/component.js"]), File.ReadAllBytes(loader));
        Assert.False(Stage(old.Manifest, old.Payload).GetProperty("changed").GetBoolean());
        Assert.Equal(Convert.FromBase64String(next.Payload["spxml/component.js"]), File.ReadAllBytes(loader));
    }

    [Fact]
    public void External_loader_edit_prevents_upgrade_without_selecting_or_staging_the_candidate()
    {
        var old = OlderBundle();
        Stage(old.Manifest, old.Payload);
        var loader = Path.Combine(Component, "spxml/component.js");
        File.WriteAllText(loader, "// manual change");
        var pointer = Path.Combine(Component, "active.json");
        var before = File.ReadAllBytes(pointer);
        var next = Bundle();
        Assert.Throws<InvalidDataException>(() => Stage(next.Manifest, next.Payload));
        Assert.Equal("// manual change", File.ReadAllText(loader));
        Assert.Equal(before, File.ReadAllBytes(pointer));
        Assert.False(Directory.Exists(Path.Combine(Component, "releases", next.Manifest["version"]!.ToString())));
    }

    private JsonElement Stage(JsonObject manifest, Dictionary<string,string> payload) =>
        JsonDocument.Parse(KestrelInstaller.Stage(root, manifest.ToJsonString(), JsonSerializer.Serialize(payload))).RootElement.Clone();

    [Fact]
    public void Install_and_upgrade_use_only_the_components_directory()
    {
        // The HCM application may be read-only with components on a separate writable volume.
        var appPath = Path.Combine(root, ".boristype-cli-installer");
        File.WriteAllText(appPath, "outside the components volume");
        var old = OlderBundle();
        Assert.True(Stage(old.Manifest, old.Payload).GetProperty("changed").GetBoolean());
        var next = Bundle();
        Assert.True(Stage(next.Manifest, next.Payload).GetProperty("changed").GetBoolean());
        Assert.False(Stage(next.Manifest, next.Payload).GetProperty("changed").GetBoolean());
        Assert.Equal("outside the components volume", File.ReadAllText(appPath));
        var working = Path.Combine(root, "components", ".boristype-cli-installer");
        Assert.Equal(Path.Combine(working, ".install.lock"), Assert.Single(Directory.EnumerateFileSystemEntries(working)));
    }

    [Fact]
    public async Task Concurrent_first_staging_publishes_once_and_reports_restart()
    {
        var (manifest, payload) = Bundle();
        var replies = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Run(() => Stage(manifest, payload))));
        Assert.Single(replies, r => r.GetProperty("changed").GetBoolean());
        Assert.DoesNotContain(AppDomain.CurrentDomain.GetAssemblies(), assembly => assembly.GetName().Name == "BorisType.CliLoader.V1");
        Assert.All(replies, r => Assert.Equal("restart_required", r.GetProperty("status").GetString()));
        Assert.Equal(manifest["buildId"]!.ToString(), replies[0].GetProperty("installedBuildId").GetString());
        Assert.True(File.Exists(Path.Combine(Component, "active.json")));
    }

    [Fact]
    public void Legacy_component_upgrade_keeps_locked_previous_dll_and_scripts()
    {
        var (manifest, payload) = Bundle();
        Directory.CreateDirectory(Path.Combine(Component, "spxml"));
        foreach (var path in new[] {"package.json", "spxml/component.xml"})
            File.Copy(Path.Combine(assets,path), Path.Combine(Component,path));
        var legacy = Path.Combine(AppContext.BaseDirectory, "legacy-component.js");
        var loader = Path.Combine(Component, "spxml/component.js");
        File.Copy(legacy, loader);
        var originalLibrary = Path.Combine(Component, "spxml/objects.bs");
        File.WriteAllText(originalLibrary,"legacy component");
        var dll = Path.Combine(root,"BorisType.CliTransport.V1.dll");
        File.WriteAllText(dll,"legacy loaded handle");
        using var locked = new FileStream(dll, FileMode.Open, FileAccess.Read, FileShare.Read);
        Assert.True(Stage(manifest, payload).GetProperty("changed").GetBoolean());
        Assert.Equal("legacy component",File.ReadAllText(originalLibrary));
        Assert.Equal(File.ReadAllBytes(Path.Combine(assets,"spxml/component.js")),File.ReadAllBytes(loader));
        Assert.False(Stage(manifest, payload).GetProperty("changed").GetBoolean());
        Assert.Equal("legacy loaded handle", File.ReadAllText(dll));
    }

    [Fact]
    public void Malformed_payload_stays_outside_component_and_corruption_is_not_overwritten()
    {
        var (manifest, payload) = Bundle();
        var original = payload["release/spxml/objects.bs"];
        payload["release/spxml/objects.bs"] = Convert.ToBase64String("other bytes"u8);
        Assert.Throws<InvalidDataException>(() => Stage(manifest, payload));
        Assert.False(Directory.Exists(Component));
        payload["release/spxml/objects.bs"] = original;
        Stage(manifest, payload);
        var marker = Path.Combine(Component, "active.json");
        var selection = File.ReadAllBytes(marker);
        var release = Path.Combine(Component, "releases", manifest["version"]!.ToString());
        File.WriteAllText(Path.Combine(release,"spxml/objects.bs"), "foreign");
        Assert.Throws<InvalidDataException>(() => Stage(manifest, payload));
        Assert.Equal("foreign", File.ReadAllText(Path.Combine(release,"spxml/objects.bs")));
        Assert.Equal(selection,File.ReadAllBytes(marker));
    }

    [Fact]
    public void Same_version_with_changed_scripts_is_a_conflict()
    {
        var (manifest,payload) = Bundle();
        Stage(manifest,payload);
        var asset = manifest["files"]!.AsArray().Single(f => (string?)f!["path"] == "release/spxml/objects.bs")!;
        byte[] other = "different packaged library"u8.ToArray();
        asset["bytes"] = other.Length;
        asset["sha256"] = Convert.ToHexStringLower(SHA256.HashData(other));
        payload["release/spxml/objects.bs"] = Convert.ToBase64String(other);
        var error = Assert.Throws<InvalidDataException>(() => Stage(manifest,payload));
        Assert.Contains("Conflicting CLI build",error.Message);
    }
}
