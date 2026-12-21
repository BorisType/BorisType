using System.Text.Json;

namespace BorisType.CliTransport;

// Called only after rejecting duplicate JSON properties. Use the same canonical
// IDs as the handlers. A missing or unrecognized selector stays exclusive.
internal static class RequestKeys
{
    private static string? Text(JsonElement body, string property) =>
        body.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    internal static string[]? ById(JsonElement body) =>
        Text(body, "id") is { Length: > 0 and <= 20 } id && PackageArguments.CanonicalId(id) ? [id] : null;

    internal static string[]? Object(JsonElement body) =>
        Text(body, "mode") is "replace" or "patch" or "trash" ? ById(body) : null;

    // Read-only registry snapshots can run together. A patch needs the whole XML.
    internal static string[]? CustomFields(JsonElement body) =>
        Text(body, "operation") is "list" or "get" ? [] : null;

    // Writers still share schema, identity and import state. On Linux a status
    // reader can open the last published receipt even while the writer replaces it.
    internal static string[] Package(JsonElement body) =>
        OperatingSystem.IsLinux() && Text(body, "operation") == "status" ? [] : ["state"];
}
