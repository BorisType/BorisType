using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using BorisType.CliLoader;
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

    private (JsonObject Manifest, Dictionary<string,string> Payload) OtherBundle()
    {
        var (manifest, payload) = Bundle();
        const string name = "BorisType.CliTransport.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.dll";
        var assembly = manifest["files"]!.AsArray().Single(f => ((string)f!["path"]!).Contains("CliTransport"))!;
        payload.Remove((string)assembly["path"]!);
        assembly["path"] = "release/" + name;
        byte[] dll = File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "fixtures/other-generation", name));
        using var pe = new PEReader(new MemoryStream(dll));
        var metadata = pe.GetMetadataReader();
        manifest["transportId"] = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        manifest["buildId"] = metadata.GetGuid(metadata.GetModuleDefinition().Mvid).ToString("D");
        assembly["bytes"] = dll.Length;
        assembly["sha256"] = Convert.ToHexStringLower(SHA256.HashData(dll));
        payload["release/" + name] = Convert.ToBase64String(dll);
        return (manifest, payload);
    }

    [Fact]
    public void Loader_requires_one_identity_matching_the_directory_for_both_formats()
    {
        var (manifest, payload) = Bundle();
        var id = manifest["transportId"]!.ToString();
        Stage(manifest, payload);
        var directory = Path.Combine(Component, "transports", id);
        Assert.Equal("BorisType.CliTransport." + id, TransportManifest.Read(directory, id).AssemblyName);
        Assert.Throws<InvalidDataException>(() => TransportManifest.Read(directory, "v11"));
        var path = Path.Combine(directory, "manifest.json");
        var disk = JsonNode.Parse(File.ReadAllBytes(path))!.AsObject();
        disk["version"] = 11;
        File.WriteAllText(path, disk.ToJsonString());
        Assert.Throws<InvalidDataException>(() => TransportManifest.Read(directory, id));
        Assert.Throws<InvalidDataException>(() => TransportManifest.Read(directory, "v11"));
        disk.Remove("transportId");
        File.WriteAllText(path, disk.ToJsonString());
        Assert.Equal("BorisType.CliTransport.V11", TransportManifest.Read(directory, "v11").AssemblyName);
        Assert.Throws<InvalidDataException>(() => TransportManifest.Read(directory, id));
    }

    [Fact]
    public void A_current_release_requires_the_loader_even_if_the_payload_matches_the_manifest()
    {
        var (manifest, payload) = Bundle();
        var files = manifest["files"]!.AsArray();
        var path = "BorisType.CliLoader.V" + manifest["loaderRevision"] + ".dll";
        files.Remove(files.Single(f => (string?)f!["path"] == path));
        payload.Remove(path);
        Assert.Throws<InvalidDataException>(() => Stage(manifest, payload));
        Assert.False(Directory.Exists(Component));
    }

    [Fact]
    public void A_different_assembly_cannot_be_installed_as_the_resident_loader()
    {
        var (manifest, payload) = Bundle();
        var files = manifest["files"]!.AsArray();
        var path = "BorisType.CliLoader.V" + manifest["loaderRevision"] + ".dll";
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
    public void Adding_a_generation_never_changes_the_first_in_either_installation_order(bool newerFirst)
    {
        var first = newerFirst ? OtherBundle() : Bundle();
        var next = newerFirst ? Bundle() : OtherBundle();
        Stage(first.Manifest, first.Payload);
        var generation = first.Manifest["transportId"]!.ToString();
        var release = Path.Combine(Component, "transports", generation);
        var original = File.ReadAllBytes(Path.Combine(release, "manifest.json"));
        using var locked = File.OpenRead(Directory.GetFiles(release, "*.dll").Single());
        Assert.True(Stage(next.Manifest, next.Payload).GetProperty("changed").GetBoolean());
        Assert.False(Stage(first.Manifest, first.Payload).GetProperty("changed").GetBoolean());
        Assert.Equal(original, File.ReadAllBytes(Path.Combine(release, "manifest.json")));
        Assert.Equal(2, Directory.GetDirectories(Path.Combine(Component, "transports")).Length);
        Assert.Single(Directory.GetDirectories(Path.Combine(Component, "loaders")));
        Assert.False(File.Exists(Path.Combine(Component, "active.json")));
    }

    [Fact]
    public void Disabled_generation_is_not_reinstalled_or_silently_enabled()
    {
        var first = Bundle();
        Stage(first.Manifest, first.Payload);
        var marker = Path.Combine(Component, "transports", first.Manifest["transportId"]!.ToString(), "disabled");
        File.WriteAllText(marker, "");
        Assert.Throws<InvalidDataException>(() => Stage(first.Manifest, first.Payload));
        var next = OtherBundle();
        Assert.True(Stage(next.Manifest, next.Payload).GetProperty("changed").GetBoolean());
        Assert.True(File.Exists(marker));
    }

    [Fact]
    public void External_loader_edit_prevents_installation_of_another_generation()
    {
        var first = Bundle();
        Stage(first.Manifest, first.Payload);
        var loader = Path.Combine(Component, "spxml/component.js");
        File.WriteAllText(loader, "// manual change");
        var next = OtherBundle();
        Assert.Throws<InvalidDataException>(() => Stage(next.Manifest, next.Payload));
        Assert.Equal("// manual change", File.ReadAllText(loader));
        Assert.False(Directory.Exists(Path.Combine(Component, "transports", next.Manifest["transportId"]!.ToString())));
    }

    private JsonElement Stage(JsonObject manifest, Dictionary<string,string> payload) =>
        JsonDocument.Parse(KestrelInstaller.Stage(root, manifest.ToJsonString(), JsonSerializer.Serialize(payload))).RootElement.Clone();

    [Fact]
    public void Install_and_upgrade_use_only_the_components_directory()
    {
        // The HCM application may be read-only with components on a separate writable volume.
        var appPath = Path.Combine(root, ".boristype-cli-installer");
        File.WriteAllText(appPath, "outside the components volume");
        var old = OtherBundle();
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
        Assert.DoesNotContain(AppDomain.CurrentDomain.GetAssemblies(), assembly => assembly.GetName().Name?.StartsWith("BorisType.CliLoader.V", StringComparison.Ordinal) == true);
        Assert.All(replies, r => Assert.Equal("restart_required", r.GetProperty("status").GetString()));
        Assert.Equal(manifest["transportId"]!.ToString(), replies[0].GetProperty("installedTransportId").GetString());
        Assert.Equal(manifest["buildId"]!.ToString(), replies[0].GetProperty("installedBuildId").GetString());
        Assert.True(File.Exists(Path.Combine(Component, "loader.json")));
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
        // A future SDK contains only its own generation. It cannot migrate the old v1 middleware alone.
        var future = OtherBundle();
        var error = Assert.Throws<InvalidDataException>(() => Stage(future.Manifest, future.Payload));
        Assert.Contains("v1", error.Message);
        Assert.Equal(File.ReadAllBytes(legacy), File.ReadAllBytes(loader));
        Assert.False(File.Exists(Path.Combine(Component, "loader.json")));
        Assert.Throws<InvalidDataException>(() => Stage(manifest, payload));
    }

    [Theory]
    [InlineData("../v1")]
    [InlineData("v11")]
    [InlineData("0123456789")]
    public void Installer_rejects_invalid_transport_ids_before_publication(string id)
    {
        var (manifest, payload) = Bundle();
        manifest["transportId"] = id;
        Assert.Throws<InvalidDataException>(() => Stage(manifest, payload));
        Assert.False(Directory.Exists(Component));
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
        var marker = Path.Combine(Component, "loader.json");
        var selection = File.ReadAllBytes(marker);
        var release = Path.Combine(Component, "transports", manifest["transportId"]!.ToString());
        File.WriteAllText(Path.Combine(release,"spxml/objects.bs"), "foreign");
        Assert.Throws<InvalidDataException>(() => Stage(manifest, payload));
        Assert.Equal("foreign", File.ReadAllText(Path.Combine(release,"spxml/objects.bs")));
        Assert.Equal(selection,File.ReadAllBytes(marker));
    }

    [Fact]
    public void Same_transport_id_with_changed_scripts_is_a_conflict()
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

    [Fact]
    public void Generation_changes_need_exact_key_explicit_apply_and_a_disabled_startup_for_removal()
    {
        var (manifest, payload) = Bundle();
        var current = manifest["transportId"]!.ToString();
        Stage(manifest, payload);
        var other = OtherBundle();
        Stage(other.Manifest, other.Payload);
        var id = other.Manifest["transportId"]!.ToString();
        var path = Path.Combine(Component, "transports", id);
        var marker = Path.Combine(path, "disabled");
        var live = new Dispatcher();
        live.Add(id, Guid.NewGuid(), () => throw new Exception("must not load"));
        GenerationResult Run(string op, string key, bool apply = true) =>
            GenerationStore.Manage(Component, live, current, op, key, apply);
        Assert.Equal("current-generation", Run("disable", current).Error);
        Assert.Equal("invalid-request", Run("disable", id[..12]).Error);
        Assert.Equal("invalid-request", Run("disable", "../" + id).Error);
        Assert.True(Run("disable", id, false).Changed);
        Assert.False(File.Exists(marker));
        Assert.True(Run("disable", id).RestartRequired);
        Assert.True(File.Exists(marker));
        var registered = TransportManifest.Read(path, id);
        Assert.Throws<InvalidDataException>(() => registered.Verify(path));
        registered.Verify(path, allowPendingDisable: true);
        Assert.False(Run("disable", id).Changed);
        Assert.Equal("disable-and-restart-first", Run("prune", id).Error);
        Assert.False(Run("enable", id).RestartRequired);
        Assert.False(File.Exists(marker));
        Assert.True(Run("disable", id).Changed);
        live = new Dispatcher();
        live.Disable(id);
        Assert.True(Run("prune", id, false).Changed);
        Assert.True(File.Exists(marker));
        var stray = Path.Combine(path, "operator-data");
        File.WriteAllText(stray, "keep");
        Assert.Equal("invalid-installation", Run("prune", id).Error);
        Assert.True(File.Exists(stray));
        File.Delete(stray);
        Assert.True(Run("prune", id).Applied);
        Assert.False(Directory.Exists(path));
        Assert.True(Directory.Exists(Path.Combine(Component, "transports", current)));
        Assert.Empty(live.Disabled);
    }
}
