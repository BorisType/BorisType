using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Datex.Core;
using Datex.Global;

namespace BorisType.CliTransport;

internal static class PackagesEndpoint
{
    private const string Library = "x-local://components/bt_cli_transport_v1/spxml/package-operation.bs";
    private const string ApprovedUrl = "x-local://components/bt_cli_transport_v1/approved-packages/";
    private const string RootUrl = "x-local://trash/boristype_packages/";
    private const int ChunkBytes = 262144;
    private static readonly string[] Selections = ["includeFiles", "includeCustomTemplates", "includeAccessRoles", "includeDeletions", "includeLists"];
    private static readonly string[] Controls = ["allowVersionMismatch", "allowReimport", "skipConflictingIds"];

    internal static string Run(DatexGlobal scope, JsonElement input)
    {
        var operation = "";
        string? temporary = null;
        var dispatched = false;
        try
        {
            var data = JsonNode.Parse(input.GetRawText())!.AsObject();
            operation = Get(data, "operation");
            var id = Uuid(data, "operationId");
            var root = FileEndpoint.Resolve(scope, RootUrl);
            var files = FileEndpoint.Resolve(scope, FileEndpoint.RootUrl);
            if (FileEndpoint.Contains(files, root) || FileEndpoint.Contains(root, files)) throw new UnauthorizedAccessException();
            CheckFiles(root, id);
            string? archiveName = null;
            var forms = new Dictionary<string, string>();
            switch (operation)
            {
                case "get":
                    Fields(data, "schemaId", "offset", "limit");
                    Code(data, "schemaId");
                    Integer(data, "offset", 0, 10000000);
                    Integer(data, "limit", 1, 1000);
                    break;
                case "export":
                    Fields(data, "schemaId", "revision", "expected", "objectIds", "customTemplates", "includeCategories", "includeRelatedObjects", "includeFiles", "includeAssessmentItems");
                    foreach (var flag in new[] { "includeCategories", "includeRelatedObjects", "includeFiles", "includeAssessmentItems" }) Bool(data, flag);
                    if (data.ContainsKey("schemaId"))
                    {
                        Code(data, "schemaId"); Hash(data, "revision");
                        if (Get(data, "expected").Length > 33554432 || data.ContainsKey("objectIds") || data.ContainsKey("customTemplates")) throw new InvalidDataException("Invalid saved schema selection");
                        CheckExportFiles(scope, data, files);
                    }
                    else
                    {
                        if (data.ContainsKey("revision") || data.ContainsKey("expected")) throw new InvalidDataException("Unexpected schema revision");
                        var objects = Strings(data, "objectIds", 10000, CanonicalId);
                        var templates = Strings(data, "customTemplates", 1000, x => Regex.IsMatch(x, @"\A[a-z][a-z0-9_]{0,255}\z"));
                        if (objects + templates == 0) throw new InvalidDataException("Empty export selection");
                    }
                    break;
                case "read_chunk":
                case "write_chunk":
                    var writing = operation == "write_chunk";
                    Fields(data, writing ? ["start", "end", "data"] : ["start", "end"]);
                    int start = Integer(data, "start", 0, (int)PackageArchive.MaxBytes);
                    int end = Integer(data, "end", 1, (int)PackageArchive.MaxBytes);
                    if (end <= start || end - start > ChunkBytes) throw new InvalidDataException("Invalid package chunk range");
                    if (writing)
                    {
                        var encoded = Get(data, "data");
                        if (encoded.Length > 349528) throw new InvalidDataException("Invalid chunk size");
                        var bytes = Convert.FromBase64String(encoded);
                        if (bytes.Length != end - start || Convert.ToBase64String(bytes) != encoded) throw new InvalidDataException("Invalid package chunk encoding");
                    }
                    break;
                case "finish_export":
                    Fields(data, "partial"); Bool(data, "partial"); break;
                case "upload":
                case "status":
                    Fields(data); break;
                case "seal_upload":
                    Fields(data, "sizeBytes", "sha256");
                    Integer(data, "sizeBytes", 1, (int)PackageArchive.MaxBytes);
                    var sealedHash = Hash(data, "sha256");
                    RequireOwner(scope, id);
                    using (var file = ArchiveStream(root, id, sealedHash)) { }
                    break;
                case "preview":
                case "import":
                    Fields(data, ["sourceId", "sha256", "manifest", "selectedPackages", "selectedObjects", ..Selections, ..Controls]);
                    foreach (var option in Controls) Bool(data, option);
                    foreach (var extra in Selections)
                        Bool(data, extra);
                    var source = Uuid(data, "sourceId");
                    if ((operation == "preview") != (id == source)) throw new InvalidDataException("Invalid package/source identity");
                    CheckFiles(root, source);
                    RequireOwner(scope, source);
                    var hash = Hash(data, "sha256");
                    archiveName = "checked-" + Guid.NewGuid().ToString("N") + ".zip";
                    var destination = Path.Combine(root, source, archiveName);
                    using (var original = ArchiveStream(root, source, hash))
                    using (var normalized = new FileStream(destination, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
                    {
                        temporary = destination;
                        if (!CopyApproved(scope, hash, normalized, data))
                        {
                            if (Selections.Any(key => Bool(data, key))) throw new InvalidDataException("File, template, role, list and deletion imports require a deployment-approved ZIP");
                            forms = WritableObjectForms.Read(scope);
                            PackageArchive.Prepare(original, normalized, forms, data);
                        }
                    }
                    break;
                default: throw new InvalidDataException("Unknown package operation");
            }
            dispatched = true;
            return Invoke(scope, data.ToJsonString(), archiveName ?? "", JsonSerializer.Serialize(forms));
        }
        catch (Exception e) when (e is InvalidDataException or FormatException or JsonException or InvalidOperationException or ArgumentException or System.Xml.XmlException or UnauthorizedAccessException or IOException)
        {
            return JsonSerializer.Serialize(new {
                ok = false, code = dispatched ? "PlatformError" : operation == "status" ? "ReceiptUnavailable" : "InvalidPackage",
                message = e is InvalidDataException ? e.Message : "Package input, receipt or storage unavailable",
                phase = dispatched ? "platform" : "validate", status = dispatched || operation == "status" ? "unknown" : "not_attempted"
            });
        }
        finally { if (temporary is not null) File.Delete(temporary); }
    }

    private static void CheckExportFiles(DatexGlobal scope, JsonObject data, string writable)
    {
        // Native create_list_package copies these saved source URLs and embeds the file codes into temporary names.
        var query = JsonSerializer.Serialize(new { operation = "get", operationId = Get(data, "operationId"), schemaId = Get(data, "schemaId"), offset = 0, limit = 1 });
        using var lookup = JsonDocument.Parse(Invoke(scope, query, "", "{}"));
        if (!lookup.RootElement.GetProperty("ok").GetBoolean()) throw new InvalidDataException("Saved package schema unavailable");
        var body = lookup.RootElement.GetProperty("body");
        if (body.GetProperty("snapshot").GetString() != Get(data, "expected")) throw new InvalidDataException("Saved package schema changed");
        foreach (var file in body.GetProperty("result").GetProperty("settings").GetProperty("files").EnumerateArray())
        {
            var url = file.GetProperty("url").GetString();
            var code = file.GetProperty("code").GetString();
            if (code == null || !Regex.IsMatch(code, @"\A[A-Za-z0-9_-]{1,128}\z") || url == null ||
                !Regex.IsMatch(url, @"\Ax-local://[A-Za-z0-9/_~.-]+\z") ||
                url[10..].Split('/').Any(s => s is "" or "." or ".." || s.EndsWith('.')))
                throw new InvalidDataException("Saved file has an unsupported source URL or file code");
            var path = FileEndpoint.Resolve(scope, url);
            if (Path.GetRelativePath(writable, path) == "." || !FileEndpoint.Contains(writable, path)) throw new InvalidDataException("Saved package file lies outside the configured file root");
            foreach (var segment in Path.GetRelativePath(writable, path).Split(Path.DirectorySeparatorChar)) TransferFiles.Segment(segment);
            TransferFiles.CheckAncestors(path);
            if (!File.Exists(path)) throw new InvalidDataException("Saved package file is unavailable");
        }
    }

    private static bool CopyApproved(DatexGlobal scope, string hash, Stream destination, JsonObject request)
    {
        var root = FileEndpoint.Resolve(scope, ApprovedUrl);
        var writable = FileEndpoint.Resolve(scope, FileEndpoint.RootUrl);
        if (FileEndpoint.Contains(writable, root) || FileEndpoint.Contains(root, writable)) throw new UnauthorizedAccessException();
        var dir = Path.Combine(root, hash);
        TransferFiles.CheckAncestors(dir);
        if (!Directory.Exists(dir)) return false;
        var manifestPath = Path.Combine(dir, "manifest.json");
        var approval = JsonNode.Parse(TransferFiles.ReadBounded(manifestPath, 16 * 1024 * 1024))?.AsObject();
        if ((string?)approval?["sha256"] != hash || approval["parts"] is not JsonArray parts) throw new InvalidDataException("Invalid deployment approval");
        PackageArchive.CheckSelection(request, parts, true);
        var pinned = Path.Combine(dir, "archive.zip");
        TransferFiles.CheckAncestors(pinned);
        using var file = File.OpenRead(pinned);
        if (file.Length is < 1 or > PackageArchive.MaxBytes) throw new InvalidDataException("Invalid approved ZIP size");
        // Stream only deployed bytes to WebSoft; the caller's upload supplies identity, never a code grant.
        using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        byte[] buffer = new byte[64 * 1024];
        int n;
        while ((n = file.Read(buffer)) > 0)
        {
            if (destination.Position + n > PackageArchive.MaxBytes) throw new InvalidDataException("Approved ZIP exceeds limit");
            digest.AppendData(buffer, 0, n);
            destination.Write(buffer, 0, n);
        }
        if (Convert.ToHexStringLower(digest.GetHashAndReset()) != hash) throw new InvalidDataException("Installed package differs from approved SHA-256");
        return true;
    }

    private static string Invoke(DatexGlobal scope, string request, string archiveName, string forms)
    {
        var result = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [Library, "BtDirectPackage", request, archiveName, forms], typeof(string)) as string;
        return result != null && Encoding.UTF8.GetByteCount(result) <= 40 * 1024 * 1024 ? result : throw new InvalidDataException("Invalid native package response");
    }

    private static void RequireOwner(DatexGlobal scope, string id)
    {
        using var status = JsonDocument.Parse(Invoke(scope, JsonSerializer.Serialize(new { operation = "status", operationId = id }), "", "{}"));
        if (!status.RootElement.GetProperty("ok").GetBoolean() || status.RootElement.GetProperty("body").GetProperty("operationId").GetString() != id)
            throw new InvalidDataException("Owned package receipt is unavailable");
    }

    private static MemoryStream ArchiveStream(string root, string id, string expectedHash)
    {
        var bytes = TransferFiles.ReadBounded(Path.Combine(root, id, "archive.zip"), (int)PackageArchive.MaxBytes);
        if (Convert.ToHexStringLower(SHA256.HashData(bytes)) != expectedHash) throw new InvalidDataException("Uploaded package hash differs from its binding");
        return new MemoryStream(bytes, writable: false);
    }

    private static void CheckFiles(string root, string id)
    {
        TransferFiles.CheckAncestors(Path.Combine(root, "identity.txt"));
        foreach (var file in new[] { "archive.zip", "receipt.json", "binding.json", "owned-paths.json", "view.xml", "source.json", "download-urls.json" })
            TransferFiles.CheckAncestors(Path.Combine(root, id, file));
    }

    private static string Get(JsonObject data, string key) => (string?)data[key] ?? throw new InvalidDataException("Missing package field " + key);
    private static void Fields(JsonObject data, params string[] allowed)
    {
        if (data.Any(pair => pair.Key is not ("operation" or "operationId") && !allowed.Contains(pair.Key))) throw new InvalidDataException("Unexpected package argument");
    }
    private static bool Bool(JsonObject data, string key) => (bool?)data[key] ?? throw new InvalidDataException("Missing package flag " + key);
    private static int Integer(JsonObject data, string key, int min, int max) =>
        (int?)data[key] is int n && n >= min && n <= max ? n : throw new InvalidDataException("Invalid package integer " + key);
    private static string Uuid(JsonObject data, string key) =>
        Guid.TryParseExact(Get(data, key), "D", out var id) && id.ToString("D") == Get(data, key) ? id.ToString("D") : throw new InvalidDataException("Invalid package UUID");
    private static string Hash(JsonObject data, string key) =>
        Get(data, key) is string hash && Regex.IsMatch(hash, @"\A[a-f0-9]{64}\z") ? hash : throw new InvalidDataException("Invalid package hash");
    private static void Code(JsonObject data, string key)
    {
        if (!Regex.IsMatch(Get(data, key), @"\A[A-Za-z0-9_-]{1,128}\z")) throw new InvalidDataException("Invalid schema code");
    }
    private static bool CanonicalId(string id) => ulong.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out var n) && n != 0 && id == n.ToString(CultureInfo.InvariantCulture);
    private static int Strings(JsonObject data, string key, int limit, Func<string,bool> valid)
    {
        if (!data.ContainsKey(key)) return 0;
        var array = data[key] as JsonArray ?? throw new InvalidDataException("Expected a package selection array");
        if (array.Count > limit || array.Any(o => (string?)o is not string value || !valid(value))) throw new InvalidDataException("Invalid package selection");
        return array.Count;
    }
}
