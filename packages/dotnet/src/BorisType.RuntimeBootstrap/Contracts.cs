using System.Text.Json;
using System.Text.Json.Serialization;

namespace BorisType.RuntimeBootstrap;

internal sealed record ArtifactFile(string Path, int Bytes, string Sha256);
internal sealed class InstallFailure(string reason) : Exception(reason);

internal static class Wire
{
    internal static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        MaxDepth = 16,
    };
}
