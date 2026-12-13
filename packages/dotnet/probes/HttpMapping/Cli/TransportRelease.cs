using System.Reflection;

namespace BorisType.CliTransport;

internal static class TransportRelease
{
    private static readonly Assembly Assembly = typeof(TransportRelease).Assembly;
    internal static readonly int Version = Assembly.GetName().Version!.Major;
    internal static readonly string Prefix = "/api/boristype/v" + Version;
    internal static readonly string BuildId = Assembly.ManifestModule.ModuleVersionId.ToString("D");
    internal static readonly string LibraryRoot = Assembly.GetCustomAttributes<AssemblyMetadataAttribute>().Any(a => a.Key == "BorisType.Generation")
        ? "x-local://components/bt_cli_transport_v1/transports/v" + Version + "/spxml/"
        : "x-local://components/bt_cli_transport_v1/spxml/";

    // Set once by the loader before publishing this generation's delegate.
    internal static Func<string, int, SemaphoreSlim> Gate = (_, count) => new(count, count);
}
