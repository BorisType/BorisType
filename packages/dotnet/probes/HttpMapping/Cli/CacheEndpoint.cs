using System.Globalization;
using System.Text.Json;
using Datex.Global;

namespace BorisType.CliTransport;

internal static class CacheEndpoint
{
    private static bool Id(string? value) => value is { Length: > 0 and <= 20 } && value[0] != '0' &&
        ulong.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out _);

    internal static string Run(DatexGlobal scope, JsonElement input)
    {
        if (input.EnumerateObject().Count() != 3 || !input.TryGetProperty("kind",out var kind) ||
            !input.TryGetProperty("id",out var id) || !Id(id.GetString()))
            throw new InvalidDataException("Expected one object ID");
        var valid = kind.GetString() switch
        {
            "page" => input.TryGetProperty("evict",out var entry) && (entry.GetString() == "" || Id(entry.GetString())),
            "document" => input.TryGetProperty("refresh",out var refresh) && refresh.ValueKind is JsonValueKind.True or JsonValueKind.False,
            _ => false
        };
        if (!valid) throw new InvalidDataException("Invalid cache scope");
        var json = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
            [TransportRelease.LibraryRoot + "objects.bs", "BtCache", input.GetRawText()], typeof(string)) as string;
        return json is { Length: <= 65536 } ? json : throw new InvalidDataException("Missing cache receipt");
    }
}
