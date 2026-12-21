using System.Text;
using System.Text.Json;
using Datex.Global;

namespace BorisType.CliTransport;

// Uses the same authenticated, author-bound request as the other platform operations.
internal static class ExecuteEndpoint
{
    internal static string Run(DatexGlobal scope, JsonElement input)
    {
        if (input.EnumerateObject().Count() != 1 || !input.TryGetProperty("code", out var code) ||
            code.ValueKind != JsonValueKind.String)
            throw new InvalidDataException("Expected BorisScript source");
        var source = code.GetString()!;
        // Project startup scripts can include embedded XML. CLI exec and MCP have a separate 64 KiB input limit.
        if (string.IsNullOrWhiteSpace(source) || source.Contains('\0') || Encoding.UTF8.GetByteCount(source) > 4 * 1024 * 1024)
            throw new InvalidDataException("Invalid BorisScript source");
        var json = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
            [TransportRelease.LibraryRoot + "xquery.bs", "BtExecuteJson", source], typeof(string)) as string;
        return json != null && Encoding.UTF8.GetByteCount(json) <= 512 * 1024
            ? json : throw new InvalidOperationException("Invalid execution result");
    }
}
