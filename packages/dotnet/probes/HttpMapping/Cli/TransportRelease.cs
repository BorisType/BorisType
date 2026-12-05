using System.Reflection;

namespace BorisType.CliTransport;

internal static class TransportRelease
{
    private static readonly Assembly Assembly = typeof(TransportRelease).Assembly;
    internal static readonly string Version = Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion;
    internal static readonly string BuildId = Assembly.ManifestModule.ModuleVersionId.ToString("D");
    internal static readonly string LibraryRoot = Assembly.GetName().Name == "BorisType.CliTransport.V1"
        ? "x-local://components/bt_cli_transport_v1/spxml/"
        : "x-local://components/bt_cli_transport_v1/releases/" + Version + "/spxml/";
}
