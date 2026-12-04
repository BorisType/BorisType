using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Datex.Global;

namespace BorisType.CliTransport;

internal static class QueryEndpoint
{
    private const string Libraries = "x-local://components/bt_cli_transport_v1/spxml/";
    private const string Name = @"[a-zA-Z_][a-zA-Z_0-9]{0,127}";
    private const string Field = $"(?:'{Name}'|\"{Name}\")";
    private const string TextLiteral = """(?:'[\p{L}\p{N}_. :@-]{0,4096}'|"[\p{L}\p{N}_. :@-]{0,4096}"|-?[0-9]{1,20})""";
    // A whole catalog scan, with an optional field equality and optional Fields projection.
    // Any expression outside this grammar must match an installed query byte for byte.
    private static readonly Regex CatalogLookup = new(
        @"\A[ \t\r\n]*for[ \t\r\n]+\$(?<var>" + Name + @")[ \t\r\n]+in[ \t\r\n]+" + Name +
        @"(?:[ \t\r\n]+where[ \t\r\n]+\$\k<var>/" + Name + @"[ \t\r\n]*=[ \t\r\n]*" + TextLiteral + ")?" +
        @"[ \t\r\n]+return[ \t\r\n]+\$\k<var>(?:/Fields\([ \t\r\n]*" + Field +
        @"(?:[ \t\r\n]*,[ \t\r\n]*" + Field + @"){0,127}[ \t\r\n]*\))?[ \t\r\n]*\z",
        RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(250));

    private static bool IsInstalled(DatexGlobal scope, string digest, byte[] expected)
    {
        var path = FileEndpoint.Resolve(scope, Libraries + "queries/" + digest + ".xq");
        if (FileEndpoint.Contains(FileEndpoint.Resolve(scope, FileEndpoint.RootUrl), path))
            throw new UnauthorizedAccessException("Query store overlaps the writable root");
        TransferFiles.CheckAncestors(path);
        if (!File.Exists(path)) return false;
        using var file = File.OpenRead(path);
        if (file.Length != expected.Length) return false;
        var bytes = new byte[expected.Length];
        file.ReadExactly(bytes);
        return file.ReadByte() == -1 && expected.AsSpan().SequenceEqual(bytes);
    }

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
        var select = CatalogSelect.Render(query);
        if (select != null) query = select;
        else if (!CatalogLookup.IsMatch(query))
        {
            var bytes = Encoding.UTF8.GetBytes(query);
            var digest = Convert.ToHexStringLower(SHA256.HashData(bytes));
            if (!IsInstalled(scope, digest, bytes))
                return JsonSerializer.Serialize(new { error = $"Direct XQuery requires this query ({digest}) in the deployed component. Use prepare-query.mjs to install its exact UTF-8 text." });
        }

        // Pass the text as a Datex value to a fixed function. The function calls the native XQuery API.
        var json = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [Libraries + "xquery.bs", "BtQueryJson", query, maxRows], typeof(string)) as string;
        return json != null && Encoding.UTF8.GetByteCount(json) <= 512 * 1024 ? json : throw new InvalidOperationException("Invalid query result");
    }
}
