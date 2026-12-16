using System.Text.Json;
using System.Text.RegularExpressions;
using Datex.Global;

namespace BorisType.CliTransport;

internal static class ResourceEndpoint
{
    internal static string Run(DatexGlobal scope, JsonElement input)
    {
        if (input.EnumerateObject().Count() != 1 || !input.TryGetProperty("url", out var field) ||
            field.ValueKind != JsonValueKind.String || field.GetString() is not { Length: <= 2048 } url ||
            !Regex.IsMatch(url, @"\Ax-local://[A-Za-z0-9_-]+/[^\x00-\x1f\x7f\\?#:]+\z") ||
            url[10..].Split('/').Any(p => p.Length == 0 || p[^1] is '.' or ' ' ||
                Regex.IsMatch(p, @"\A(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|\z)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)))
            throw new InvalidDataException("Invalid resource URL");
        var json = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
            [TransportRelease.LibraryRoot + "objects.bs", "BtInspectResource", url], typeof(string)) as string;
        return json is { Length: <= 1500000 } ? json : throw new InvalidDataException("Invalid resource response");
    }
}
