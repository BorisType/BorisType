using System.Text;
using System.Text.Json;
using Datex.Global;

namespace BorisType.CliTransport;

internal static class QueryEndpoint
{
    private const string Libraries = "x-local://components/bt_cli_transport_v1/spxml/";
    internal static string Run(DatexGlobal scope, JsonElement input)
    {
        if (input.ValueKind != JsonValueKind.Object || input.EnumerateObject().Count() != 2 ||
            !input.TryGetProperty("query", out var text) || text.ValueKind != JsonValueKind.String ||
            !input.TryGetProperty("maxRows", out var rows) || rows.ValueKind != JsonValueKind.Number ||
            !rows.TryGetInt32(out var maxRows) || maxRows is < 1 or > 1000)
            throw new InvalidDataException("Invalid XQuery arguments");
        var query = text.GetString()!;
        if (string.IsNullOrWhiteSpace(query) || query.Contains('\0') || Encoding.UTF8.GetByteCount(query) > 65536)
            throw new InvalidDataException("Invalid XQuery text");
        // Pass the text as a Datex value to a fixed function. The function calls the native XQuery API.
        var json = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [Libraries + "xquery.bs", "BtQueryJson", query, maxRows], typeof(string)) as string;
        return json != null && Encoding.UTF8.GetByteCount(json) <= 512 * 1024 ? json : throw new InvalidOperationException("Invalid query result");
    }
}
