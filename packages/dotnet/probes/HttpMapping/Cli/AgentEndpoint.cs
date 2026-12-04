using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Datex.Global;

namespace BorisType.CliTransport;

internal static class AgentEndpoint
{
    private const string Library = "x-local://components/bt_cli_transport_v1/spxml/run-agent.bs";
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false,
        NumberHandling = JsonNumberHandling.Strict,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };

    private sealed record Parameter([property: JsonRequired] string Name, [property: JsonRequired] string Value);
    private sealed record AgentCall(
        [property: JsonRequired] string AgentId, [property: JsonRequired] string Mode,
        [property: JsonRequired] int WaitTimeoutMs, [property: JsonRequired] Parameter[] Params,
        [property: JsonRequired] string? ObjectId, [property: JsonRequired] string ObjectsIds);

    private static bool ValidId(string? value) => value is { Length: >= 1 and <= 20 } && value[0] != '0' &&
        value.All(ch => ch is >= '0' and <= '9') && ulong.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out _);

    private static bool NativeText(string? value, int max) => value != null && value.Length <= max &&
        !value.Any(ch => ch < 32 && ch is not ('\t' or '\r' or '\n') || ch is '\ufffe' or '\uffff');

    internal static string Run(DatexGlobal scope, JsonElement input)
    {
        var call = input.Deserialize<AgentCall>(Wire);
        if (call == null || !ValidId(call.AgentId) || call.Mode is not ("async" or "sync") ||
            call.WaitTimeoutMs is < 1 or > 20000 || (call.Mode == "async" && call.WaitTimeoutMs != 5000) ||
            (call.ObjectId != null && !ValidId(call.ObjectId)) || call.ObjectsIds is null ||
            call.ObjectsIds.Length > 256 * 21 || call.Params is null || call.Params.Length > 32)
            throw new InvalidDataException("Invalid agent launch arguments");
        if (call.ObjectsIds.Length != 0)
        {
            var ids = call.ObjectsIds.Split(';');
            if (ids.Length > 256 || !ids.All(ValidId)) throw new InvalidDataException("Invalid agent object IDs");
        }
        var names = new HashSet<string>(StringComparer.Ordinal);
        var bytes = 0;
        foreach (var parameter in call.Params)
        {
            if (parameter == null || !NativeText(parameter.Name, 128) || parameter.Name.Length == 0 ||
                parameter.Name.ToLowerInvariant() is "parenttraceid" or "__proto__" or "prototype" or "constructor" ||
                !names.Add(parameter.Name) || !NativeText(parameter.Value, 4096))
                throw new InvalidDataException("Invalid agent parameter");
            bytes += Encoding.UTF8.GetByteCount(parameter.Name) + Encoding.UTF8.GetByteCount(parameter.Value);
        }
        if (bytes > 32768) throw new InvalidDataException("Agent parameters exceed 32 KiB");

        // Forward the validated, reserialized object. No request field supplies code or a method name.
        var json = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
            [Library, "BtRunAgentJson", JsonSerializer.Serialize(call, Wire)], typeof(string)) as string;
        return json is { Length: <= 16384 } ? json : throw new InvalidOperationException("Missing agent receipt");
    }
}
