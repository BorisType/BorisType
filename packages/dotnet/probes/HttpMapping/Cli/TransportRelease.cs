using Microsoft.AspNetCore.Http;
using System.Reflection;

namespace BorisType.CliTransport;

internal static class TransportRelease
{
    private static readonly Assembly Assembly = typeof(TransportRelease).Assembly;
    internal static readonly string? TransportId = Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
        .SingleOrDefault(a => a.Key == "BorisType.TransportId")?.Value;
    internal static readonly string Prefix = TransportId == null ? "/api/boristype/v1" : "/api/boristype/builds/" + TransportId;
    internal static readonly string BuildId = Assembly.ManifestModule.ModuleVersionId.ToString("D");
    internal static readonly string LibraryRoot = TransportId == null
        ? "x-local://components/bt_cli_transport_v1/spxml/"
        : "x-local://components/bt_cli_transport_v1/transports/" + TransportId + "/spxml/";

    // Set once by the loader before publishing this generation's delegate.
    internal static Func<string, string[]?, HttpContext, Task<IDisposable?>> Reserve = null!;
    internal static SemaphoreSlim Warmup = null!;
    internal static SemaphoreSlim Uploads = null!;
}
