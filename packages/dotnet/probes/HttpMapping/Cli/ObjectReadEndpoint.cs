using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Datex.Core;
using Datex.Global;
using Microsoft.AspNetCore.Http;

namespace BorisType.CliTransport;

internal static class ObjectReadEndpoint
{
    private const int XmlLimit = 256 * 1024;
    private static readonly string LibraryRoot = TransportRelease.LibraryRoot;
    private static readonly UTF8Encoding Utf8 = new(false, true);

    internal static async Task Handle(HttpContext context)
    {
        var request = context.Request;
        var response = context.Response;
        response.Headers["X-BorisType-Object-Read"] = "1";
        response.Headers.CacheControl = "no-store";
        if (!HttpMethods.IsPost(request.Method)) { response.Headers.Allow = "POST"; response.StatusCode = 405; return; }
        if (request.QueryString.HasValue || !request.HasJsonContentType() || request.Headers.ContainsKey("Content-Encoding"))
        { response.StatusCode = 400; return; }
        if (request.ContentLength is null) { response.StatusCode = 411; return; }
        if (request.ContentLength > 16 * 1024) { response.StatusCode = 413; return; }
        string? json = null;
        try
        {
            using var body = await JsonDocument.ParseAsync(request.Body, cancellationToken: context.RequestAborted);
            var input = body.RootElement;
            if (!ValidRequest(input, out var operation)) { response.StatusCode = 400; return; }
            var status = await AdminAccess.CheckAsync(request, (scope, actor) =>
            {
                AdminAccess.BindAuthor(scope, actor);
                json = operation switch
                {
                    "package_target" => ReadLibrary(scope, "objects.bs", "BtPackageTarget", input.GetRawText()),
                    "page_tree" => ReadLibrary(scope, "objects.bs", "BtPageTree", input.GetRawText()),
                    "object_links" => ReadLibrary(scope,"objects.bs","BtObjectLinks",input.GetRawText()),
                    "get_form" => ReadForm(scope, Text(input, "formUrl")!),
                    "get_object" => ReadObject(scope, Text(input, "id")!),
                    "list_types" => ReadTypes(scope, input),
                    "list_data_types" => ReadLibrary(scope, "object-data-types.bs", "BtReadRegistryPage", input.GetRawText()),
                    _ => throw new InvalidOperationException()
                };
            });
            if (status != 204)
            {
                if (status == 401) response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
                response.StatusCode = status;
                return;
            }
        }
        catch (JsonException) { response.StatusCode = 400; return; }
        catch (Exception) { response.StatusCode = 503; return; }
        response.ContentType = "application/json; charset=utf-8";
        await response.WriteAsync(json!, context.RequestAborted);
    }

    private static string? Text(JsonElement input, string key) =>
        input.TryGetProperty(key, out var field) && field.ValueKind == JsonValueKind.String ? field.GetString() : null;

    private static bool ValidId(string? id) =>
        id is { Length: > 0 and <= 20 } && id[0] != '0' && ulong.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out _);

    private static bool ValidLinks(JsonElement input)
    {
        // Pass only a single catalog identifier to the platform query.
        if (input.EnumerateObject().Select(p => p.Name).Distinct(StringComparer.Ordinal).Count() != input.EnumerateObject().Count() ||
            !input.TryGetProperty("sourceIds",out var sources) || sources.ValueKind != JsonValueKind.Array || sources.GetArrayLength() > 50 ||
            !input.TryGetProperty("limit",out var limit) || limit.ValueKind != JsonValueKind.Number || !limit.TryGetInt32(out var count) || count is < 1 or > 50 ||
            !input.TryGetProperty("offset",out var offset) || offset.ValueKind != JsonValueKind.Number || !offset.TryGetInt32(out var skip) || skip is < 0 or > 1000000)
            return false;
        var catalog = Text(input,"catalog");
        var target = Text(input,"targetId");
        if (target != "" && !ValidId(target)) return false;
        if (catalog == "") return sources.GetArrayLength() > 0 && sources.EnumerateArray().All(v => v.ValueKind == JsonValueKind.String && ValidId(v.GetString()));
        return catalog is { Length: <= 128 } && Regex.IsMatch(catalog, @"\A[A-Za-z_][A-Za-z0-9_]*\z") &&
            sources.GetArrayLength() == 0 && target != "";
    }

    private static bool ValidRequest(JsonElement input, out string? op)
    {
        op = input.ValueKind == JsonValueKind.Object ? Text(input, "operation") : null;
        if (op is "get_object" or "page_tree") return ValidId(Text(input, "id"));
        if (op == "package_target")
        {
            if (input.TryGetProperty("id", out _))
                return ValidId(Text(input, "id")) && Text(input, "objectType") is { Length: <= 128 } type &&
                    Regex.IsMatch(type, @"\A[a-z][a-z0-9_]*\z");
            return input.TryGetProperty("ids", out var ids) && ids.ValueKind == JsonValueKind.Array &&
                ids.GetArrayLength() <= 50 && ids.EnumerateArray().All(v => v.ValueKind == JsonValueKind.String && ValidId(v.GetString())) &&
                Text(input, "mode") is { Length: <= 256 };
        }
        if (op == "object_links") return ValidLinks(input);
        if (op == "get_form") return ValidFormUrl(Text(input, "formUrl"));
        if (op is not ("list_types" or "list_data_types") ||
            !input.TryGetProperty("limit", out var limit) || limit.ValueKind != JsonValueKind.Number || !limit.TryGetInt32(out var count) || count is < 1 or > 250 ||
            !input.TryGetProperty("offset", out var offset) || offset.ValueKind != JsonValueKind.Number || !offset.TryGetInt64(out var skip) || skip is < 0 or > 9007199254740991)
            return false;
        if (op == "list_types") return (Text(input, "kind") is "" or "object" or "catalog") && Text(input, "objectType") is { Length: <= 256 };
        return new[] { "objectType", "primaryObjectType", "secondaryObjectType" }.All(key =>
            Text(input, key) is { Length: <= 256 } value && (value.Length == 0 || Regex.IsMatch(value, @"\A[A-Za-z_][A-Za-z0-9_.-]*\z")));
    }

    internal sealed record FormData(string Url, string Root, string Xml, [property: System.Text.Json.Serialization.JsonRequired] bool IsCatalog);

    private static bool ValidFormUrl(string? url, bool fromRegistry = false)
    {
        if (url is null || url.Length > 2048 || !(url.EndsWith(".xmd", StringComparison.Ordinal) ||
            fromRegistry && url.EndsWith(".xml", StringComparison.Ordinal)) ||
            !Regex.IsMatch(url, @"\Ax-(?:local|app)://[A-Za-z0-9._~!$&()+,@%/-]+\z")) return false;
        var path = Uri.UnescapeDataString(url[(url.IndexOf("://", StringComparison.Ordinal) + 3)..]);
        return !path.Any(c => char.IsControl(c) || c is '\\' or ':' or '?' or '#' or '%') &&
            path.Split('/').All(segment => segment != "" && segment != "." && segment != "..");
    }

    private static void CheckFormPath(DatexGlobal scope, string url, string appRoot, bool fromRegistry = false)
    {
        if (!ValidFormUrl(url, fromRegistry)) throw new UnauthorizedAccessException();
        var path = FileEndpoint.Resolve(scope, url);
        if (!FileEndpoint.Contains(appRoot, path)) throw new UnauthorizedAccessException();
        if (OperatingSystem.IsWindows())
            foreach (var part in path[Path.GetPathRoot(path)!.Length..].Split(Path.DirectorySeparatorChar))
                TransferFiles.Segment(part);
        TransferFiles.CheckAncestors(path);
    }

    internal static FormData? FetchForm(DatexGlobal scope, string url)
    {
        CheckFormPath(scope, url, FileEndpoint.ApplicationRoot(scope));
        var json = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
            [LibraryRoot + "read-form.bs", "BtReadForm", url], typeof(string)) as string;
        if (json == "unavailable") throw new UnauthorizedAccessException();
        if (json == "") return null;
        if (json is null || json.Length > 6 * XmlLimit + 16384) throw new InvalidDataException("Invalid form response");
        var form = JsonSerializer.Deserialize<FormData>(json) ?? throw new InvalidDataException("Missing form");
        return Utf8.GetByteCount(form.Xml) <= XmlLimit ? form : null;
    }

    private static string Failure(string id, string code, string message) =>
        JsonSerializer.Serialize(new { ok = false, id, phase = "read", writeStatus = "not_attempted", error = new { code, message } });

    private static string ReadForm(DatexGlobal scope, string url)
    {
        try
        {
            var form = FetchForm(scope, url);
            if (form is null) return Failure("", "OutputLimit", "Form XML exceeds 256 KiB");
            return JsonSerializer.Serialize(new { ok = true, formUrl = form.Url, root = form.Root, xml = form.Xml });
        }
        catch (UnauthorizedAccessException) { return Failure("", "FormUnavailable", "Expected an available local XMD form"); }
        catch (Exception) { return Failure("", "PlatformError", "Could not read the requested form"); }
    }

    private static string ReadObject(DatexGlobal scope, string id)
    {
        try
        {
            using var doc = scope.OpenDoc(unchecked((long)ulong.Parse(id, CultureInfo.InvariantCulture)));
            if (unchecked((ulong)doc.DocID).ToString(CultureInfo.InvariantCulture) != id) throw new InvalidOperationException();
            var formUrl = doc.FormUrl;
            var form = FetchForm(scope, formUrl);
            var xml = doc.TopElem.Xml;
            if (Utf8.GetByteCount(xml) > XmlLimit || form is null)
                return Failure(id, "OutputLimit", "Object or form XML exceeds 256 KiB");
            return JsonSerializer.Serialize(new { ok = true, id, formUrl, root = doc.TopElem.Name, xml, schemaXml = form.Xml });
        }
        catch (Exception) { return Failure(id, "PlatformError", "Could not read the requested document or its form"); }
    }

    private static string ReadTypes(DatexGlobal scope, JsonElement input)
    {
        const string library = "object-types.bs";
        var request = input.GetRawText();
        var candidates = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
            [LibraryRoot + library, "BtRegistryFormUrls", request], typeof(string)) as string;
        using var page = JsonDocument.Parse(candidates ?? throw new InvalidDataException());
        if (page.RootElement.ValueKind == JsonValueKind.Object) return candidates!; // SDK registry error
        var root = FileEndpoint.ApplicationRoot(scope);
        var checkedUrls = new Dictionary<string, bool>(StringComparer.Ordinal);
        foreach (var item in page.RootElement.EnumerateArray())
        {
            var url = item.GetString()!;
            if (checkedUrls.ContainsKey(url)) continue;
            try { CheckFormPath(scope, url, root, fromRegistry: true); checkedUrls[url] = true; }
            catch (Exception error) when (error is UnauthorizedAccessException or IOException or InvalidDataException)
            { checkedUrls[url] = false; }
        }
        return ReadLibrary(scope, library, "BtReadCheckedRegistryPage", request, JsonSerializer.Serialize(checkedUrls));
    }

    private static string ReadLibrary(DatexGlobal scope, string library, string method, params string[] arguments)
    {
        var json = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
            [LibraryRoot + library, method, ..arguments], typeof(string)) as string;
        if (json is null || Utf8.GetByteCount(json) > XmlLimit) throw new InvalidDataException("Invalid object read response");
        return json;
    }
}
