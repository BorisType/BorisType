using BorisType.RuntimeBootstrap;

namespace BorisType.CliLoader;

internal sealed record GenerationResult(string Action, string Generation, bool Applied, bool Changed, bool RestartRequired, string? Error);

// The marker is consumed at startup. A live process never unloads or deletes one of its handlers.
internal static class GenerationStore
{
    internal static GenerationResult Manage(string component, Dispatcher serving, string caller, string action, string key, bool apply)
    {
        GenerationResult Refuse(string reason) => new(action, key, false, false, false, reason);
        if ((!TransportManifest.IsId(key) && !TransportManifest.IsLegacy(key)) ||
            action is not ("disable" or "enable" or "prune")) return Refuse("invalid-request");
        if (caller == key) return Refuse("current-generation");
        try
        {
            var root = Path.Combine(component, "transports");
            var directory = Path.Combine(root, key);
            var marker = Path.Combine(directory, "disabled");
            var work = Path.Combine(Path.GetDirectoryName(component)!, ".boristype-cli-installer");
            var lockPath = Path.Combine(work, ".install.lock");
            ArtifactStore.RejectAncestors(lockPath);
            using var guard = new FileStream(lockPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
            ArtifactStore.RejectAncestors(marker);
            if (!Directory.Exists(directory)) return Refuse("not-installed");
            if (File.Exists(Path.Combine(root, caller, "disabled"))) return Refuse("caller-pending-disable");
            var manifest = TransportManifest.Read(directory, key);
            bool marked = File.Exists(marker);
            if (marked && new FileInfo(marker).Length != 0) return Refuse("unexpected-marker");
            manifest.Verify(directory, marked);
            if (action == "prune")
            {
                if (!marked || !serving.CanPrune(key)) return Refuse("disable-and-restart-first");
                if (apply)
                {
                    // Detach the exact verified generation while holding the install lock.
                    // Never recursively remove an operator-supplied tree or follow links.
                    var staged = Path.Combine(work, Guid.NewGuid().ToString("N"));
                    Directory.Move(directory, staged);
                    serving.ForgetDisabled(key);
                    try
                    {
                        foreach (var file in manifest.Files) File.Delete(Path.Combine(staged, file.Path));
                        File.Delete(Path.Combine(staged, "disabled"));
                        File.Delete(Path.Combine(staged, "manifest.json"));
                        Directory.Delete(Path.Combine(staged, "spxml"));
                        Directory.Delete(staged);
                    }
                    catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                    { return new(action, key, true, true, false, "cleanup-incomplete"); }
                }
                return new(action, key, apply, true, false, null);
            }

            bool disable = action == "disable";
            bool changed = marked != disable;
            if (apply && changed)
            {
                if (disable) File.Open(marker, FileMode.CreateNew, FileAccess.Write, FileShare.None).Dispose();
                else File.Delete(marker);
            }
            return new(action, key, apply, changed, disable != serving.Disabled.Contains(key), null);
        }
        catch (Exception e) when (e is InstallFailure or InvalidDataException or System.Text.Json.JsonException)
        { return Refuse("invalid-installation"); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        { return Refuse("storage-busy-or-unavailable"); }
    }
}
