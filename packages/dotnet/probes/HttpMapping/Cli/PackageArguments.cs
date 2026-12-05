using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace BorisType.CliTransport;

internal static class PackageArguments
{
    internal static readonly string[] InclusionFlags = ["includeCategories", "includeRelatedObjects", "includeFiles", "includeAssessmentItems"];

    internal static void ValidateSchema(string operation, JsonObject data)
    {
        switch (operation)
        {
            case "list": case "get":
                Fields(data, operation == "list" ? ["offset", "limit"] : ["offset", "limit", "schemaId"]);
                if (operation == "get") Code(data, "schemaId");
                Integer(data, "offset", 0, 10000000);
                Integer(data, "limit", 1, 1000);
                return;
            case "save":
                Fields(data, "schemaId", "revision", "expected", "name", "settings", "editable");
                ValidateSave(data);
                return;
            case "delete":
                Fields(data, "schemaId", "revision", "expected");
                break;
            case "add":
                Fields(data, ["schemaId", "revision", "expected", "objectIds", ..InclusionFlags]);
                foreach (var flag in InclusionFlags) Bool(data, flag);
                RequireObjects(data);
                break;
            case "remove":
                Fields(data, "schemaId", "revision", "expected", "objectIds");
                RequireObjects(data);
                break;
            default: throw new InvalidDataException("Unknown package schema operation");
        }
        RequireSnapshot(data);
    }

    private static void RequireObjects(JsonObject data)
    {
        if (Strings(data, "objectIds", 10000, CanonicalId) == 0) throw new InvalidDataException("Expected at least one object ID");
    }

    internal static void RequireSnapshot(JsonObject data)
    {
        Code(data, "schemaId");
        var revision = Hash(data, "revision");
        var expected = Get(data, "expected");
        if (Encoding.UTF8.GetByteCount(expected) > 32 * 1024 * 1024 ||
            Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(expected))) != revision)
            throw new InvalidDataException("Schema snapshot differs from its revision");
    }

    private static void ValidateSave(JsonObject data)
    {
        if (data.ContainsKey("schemaId")) RequireSnapshot(data);
        else if (!data.ContainsKey("name") || data.ContainsKey("revision") || data.ContainsKey("expected") || data.ContainsKey("editable"))
            throw new InvalidDataException("A new package schema requires a name");

        if (data.ContainsKey("name"))
        {
            var name = Get(data, "name").Trim();
            if (name.Length is 0 or > 1024) throw new InvalidDataException("Invalid package schema name");
            data["name"] = name;
        }
        foreach (var item in ObjectArray(data, "editable", 10000))
        {
            Only(item, "id", "editable");
            if (!CanonicalId(Get(item, "id"))) throw new InvalidDataException("Invalid editable object ID");
            Bool(item, "editable");
        }

        if (!data.ContainsKey("settings")) return;
        var settings = data["settings"] as JsonObject ?? throw new InvalidDataException("Expected package schema settings");
        Only(settings, "processCustomTemplates", "processAccessRoles", "customTemplates", "files");
        foreach (var flag in new[] { "processCustomTemplates", "processAccessRoles" })
            if (settings.ContainsKey(flag)) Bool(settings, flag);
        Strings(settings, "customTemplates", 1000, s => Regex.IsMatch(s, @"\A[a-z][a-z0-9_]*\z"));
        foreach (var file in ObjectArray(settings, "files", 1000))
        {
            Only(file, "code", "type", "url", "baseUrl");
            Code(file, "code");
            if (Get(file, "type") is not ("courses" or "web" or "custom_file")) throw new InvalidDataException("Invalid package file type");
            CheckLocalUrl(Get(file, "url"));
            if (file.ContainsKey("baseUrl")) CheckLocalUrl(Get(file, "baseUrl"));
        }
    }

    // A schema can refer to a future file. Resolve and check actual sources again at export.
    private static void CheckLocalUrl(string url)
    {
        if (url.Length > 2048 || !Regex.IsMatch(url, @"\Ax-local://[A-Za-z0-9_./-]+\z") ||
            url[10..].Contains("//", StringComparison.Ordinal) || url[10..].Split('/').Contains(".."))
            throw new InvalidDataException("Invalid local package URL");
    }

    private static IEnumerable<JsonObject> ObjectArray(JsonObject data, string key, int limit)
    {
        if (!data.ContainsKey(key)) yield break;
        if (data[key] is not JsonArray array || array.Count > limit) throw new InvalidDataException("Invalid package array: " + key);
        foreach (var item in array)
            yield return item as JsonObject ?? throw new InvalidDataException("Expected a package object: " + key);
    }

    private static void Only(JsonObject data, params string[] allowed)
    {
        if (data.Any(pair => !allowed.Contains(pair.Key))) throw new InvalidDataException("Unexpected package argument");
    }

    internal static string Get(JsonObject data, string key) => (string?)data[key] ?? throw new InvalidDataException("Missing package field " + key);
    internal static void Fields(JsonObject data, params string[] allowed)
    {
        Only(data, ["operation", "operationId", ..allowed]);
    }
    internal static bool Bool(JsonObject data, string key) => (bool?)data[key] ?? throw new InvalidDataException("Missing package flag " + key);
    internal static int Integer(JsonObject data, string key, int min, int max) =>
        (int?)data[key] is int n && n >= min && n <= max ? n : throw new InvalidDataException("Invalid package integer " + key);
    internal static string Uuid(JsonObject data, string key) =>
        Guid.TryParseExact(Get(data, key), "D", out var id) && id.ToString("D") == Get(data, key) ? id.ToString("D") : throw new InvalidDataException("Invalid package UUID");
    internal static string Hash(JsonObject data, string key) =>
        Get(data, key) is string hash && Regex.IsMatch(hash, @"\A[a-f0-9]{64}\z") ? hash : throw new InvalidDataException("Invalid package hash");
    internal static void Code(JsonObject data, string key)
    {
        if (!Regex.IsMatch(Get(data, key), @"\A[A-Za-z0-9_-]{1,128}\z")) throw new InvalidDataException("Invalid schema code");
    }
    internal static bool CanonicalId(string id) => ulong.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out var n) && n != 0 && id == n.ToString(CultureInfo.InvariantCulture);
    internal static int Strings(JsonObject data, string key, int limit, Func<string,bool> valid)
    {
        if (!data.ContainsKey(key)) return 0;
        var array = data[key] as JsonArray ?? throw new InvalidDataException("Expected a package selection array");
        if (array.Count > limit || array.Any(o => (string?)o is not string value || !valid(value))) throw new InvalidDataException("Invalid package selection");
        return array.Count;
    }
}
