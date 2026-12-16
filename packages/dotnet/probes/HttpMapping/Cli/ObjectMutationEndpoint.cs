using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Xml;
using Datex.Core;
using Datex.Global;
using Datex.Global.refs.xhttp;

namespace BorisType.CliTransport;

internal static class ObjectMutationEndpoint
{
    private static readonly string Library = TransportRelease.LibraryRoot + "objects.bs";
    private const int XmlBytes = 256 * 1024;
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };
    private sealed record Snapshot(string FormUrl, string Xml, string SchemaXml);
    private sealed record Request(string Mode, string Id, string? FormUrl, string? Xml, bool? DryRun, Snapshot? Expected,
        bool? ById, string? IfMatch);
    private sealed record PageTypeCopy(string Mode, string Id, string Code, string? Name);

    // Client-supplied XML paths, validated nodes, user IDs or native method names
    // are deliberately absent. The native reader rebuilds its plan from the XML.
    internal static string Run(DatexGlobal scope, JsonElement input)
    {
        if (input.TryGetProperty("mode", out var mode) && mode.ValueKind == JsonValueKind.String && mode.ValueEquals("copy_page_type"))
        {
            var copy = input.Deserialize<PageTypeCopy>(Json) ?? throw new InvalidDataException();
            if (!CanonicalId(copy.Id) || string.IsNullOrEmpty(copy.Code) ||
                !copy.Code.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '.' or '-') ||
                (input.TryGetProperty("name", out _) && !ValidPageTypeName(copy.Name)))
                throw new InvalidDataException("Invalid page type copy request");
            return (string)scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
                [Library, "BtCopyHttpPageType", copy.Id, copy.Code, copy.Name ?? ""], typeof(string));
        }
        if (mode.ValueKind == JsonValueKind.String && mode.ValueEquals("edit_page"))
        {
            var json = input.GetRawText();
            if (Encoding.UTF8.GetByteCount(json) > 128 * 1024 || !CanonicalId(input.GetProperty("id").GetString() ?? ""))
                throw new InvalidDataException("Invalid page edit request");
            return (string)scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [Library, "BtEditPage", json], typeof(string));
        }
        var req = ParseRequest(input);
        if (req.Mode == "copy")
            return (string)scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
                [Library, "BtCopyHttpObject", req.Id], typeof(string));
        string formUrl;
        string? documentRoot = null;
        if (req.ById == true)
        {
            try
            {
                using var doc = scope.OpenDoc(unchecked((long)ulong.Parse(req.Id, CultureInfo.InvariantCulture)));
                if (unchecked((ulong)doc.DocID).ToString(CultureInfo.InvariantCulture) != req.Id)
                    return Failure(req, req.Id, "validate", "not_attempted", "Conflict", "Document identity does not match the requested ID");
                formUrl = doc.FormUrl;
                documentRoot = doc.TopElem.Name;
            }
            catch (Exception) { return Failure(req, req.Id, "read", "not_attempted", "PlatformError", "Could not open the requested document"); }
        }
        else formUrl = req.FormUrl!;

        ObjectReadEndpoint.FormData? form;
        try { form = ObjectReadEndpoint.FetchForm(scope, formUrl); }
        catch (UnauthorizedAccessException)
        {
            return Failure(req, req.Id, "validate", "not_attempted", "FormUnavailable", "Expected an available local document form");
        }
        catch (Exception) when (req.ById == true)
        {
            return Failure(req, req.Id, "read", "not_attempted", "PlatformError", "Could not read the document form");
        }
        if (form == null)
            return Failure(req, req.Id, "validate", "not_attempted", "OutputLimit", "Form XML exceeds 256 KiB");
        if (form.IsCatalog || form.Url != formUrl || (req.ById == true && form.Root != documentRoot))
            return Failure(req, req.Id, "validate", "not_attempted", "FormUnavailable", "Expected an available local document form");
        var root = form.Root;

        // Native ParseJson does not decode escaped UTF-16 surrogate pairs. Pass
        // document and schema text as Datex strings, just as objects/apply does.
        var metadata = JsonSerializer.Serialize(new { req.Mode, req.Id, formUrl, req.DryRun, req.ById, req.IfMatch }, Json);
        var expectedXml = req.Expected?.Xml ?? "";
        var expectedSchema = req.Expected?.SchemaXml ?? "";
        if (req.Mode == "trash")
            return (string)scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
                [Library, "BtTrashHttpObject", metadata, root, expectedXml, expectedSchema], typeof(string));

        if (scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
            [Library, "BtPrepareHttpMutation", metadata, root, req.Xml!, expectedXml, expectedSchema], typeof(IntPtr))
            is not IntPtr state || state == IntPtr.Zero)
            throw new InvalidDataException("Missing object preparation result");
        try
        {
            if (!(bool)scope.Invoke(BmCallType.GetProperty, "needsSave", null, typeof(bool), state))
                return (string)scope.Invoke(BmCallType.GetProperty, "receipt", null, typeof(string), state);
            var id = (string)scope.Invoke(BmCallType.GetProperty, "id", null, typeof(string), state);
            if (req.DryRun == true || !CanonicalId(id) || req.Mode != "create" && id != req.Id)
                throw new InvalidDataException("Unexpected candidate identity or save during preview");
            var ptr = (IntPtr)scope.Invoke(BmCallType.GetProperty, "candidate", null, typeof(IntPtr), state);
            if (ptr == IntPtr.Zero) throw new InvalidDataException("Missing prepared document");
            using var candidate = new XmDoc(ptr, IntPtr.Zero, scope.EnvPtr, scope.SourceInfoPtr);
            if (!Matches(candidate, root, formUrl, id)) throw new InvalidDataException("Candidate identity mismatch");
            try { candidate.Save(); }
            catch (Exception) { return Failure(req, id, "save", "unknown", "PlatformError", "Save outcome unknown. Check the document before retrying"); }
            try
            {
                using var stored = scope.OpenDoc(candidate.DocID);
                if (!Matches(stored, root, formUrl, id)) throw new InvalidDataException();
                var xml = stored.TopElem.Xml;
                if (!BoundedXml(xml)) return Failure(req, id, "readback", "saved", "OutputLimit", "Saved XML exceeds 256 KiB");
                return req.Mode == "patch"
                    ? JsonSerializer.Serialize(new { ok = true, id, formUrl, root, xml, changed = true, dryRun = false, writeStatus = "saved" })
                    : JsonSerializer.Serialize(new { ok = true, id, formUrl, root, xml, writeStatus = "saved" });
            }
            catch (Exception) { return Failure(req, id, "readback", "saved", "PlatformError", "Save returned successfully but readback failed"); }
        }
        finally { DatexGlobalEssentials.FreeGlobalEnvObject(state); }
    }

    private static Request ParseRequest(JsonElement input)
    {
        var req = input.Deserialize<Request>(Json) ?? throw new InvalidDataException();
        if (req.Mode == "copy")
        {
            if (!CanonicalId(req.Id) || input.EnumerateObject().Any(property => property.Name is not ("mode" or "id")))
                throw new InvalidDataException("Copy expects only a source ID");
            return req;
        }
        if (req.Mode is not ("create" or "replace" or "patch" or "trash") ||
            (req.Mode == "create" ? req.Id != "" : !CanonicalId(req.Id)) ||
            (req.Mode == "trash" ? req.Xml != null : !BoundedXml(req.Xml)))
            throw new InvalidDataException("Invalid object mutation request");

        if (input.TryGetProperty("byId", out _))
        {
            if (req.ById != true || req.Mode == "create" ||
                input.TryGetProperty("formUrl", out _) || input.TryGetProperty("expected", out _) ||
                (req.Mode == "trash" && input.TryGetProperty("xml", out _)) ||
                (input.TryGetProperty("dryRun", out _) && (req.Mode != "patch" || !req.DryRun.HasValue)) ||
                (input.TryGetProperty("ifMatch", out _) && !CanonicalRevision(req.IfMatch)))
                throw new InvalidDataException("Invalid by-ID object mutation request");
            return req.Mode == "patch" ? req with { DryRun = req.DryRun ?? false } : req;
        }

        if (input.TryGetProperty("ifMatch", out _) || req.FormUrl is not { Length: > 0 and <= 2048 } ||
            (req.Mode == "patch") != req.DryRun.HasValue ||
            (req.Mode == "create" ? req.Expected != null :
                req.Expected == null || req.Expected.FormUrl != req.FormUrl ||
                !BoundedXml(req.Expected.Xml) || !BoundedXml(req.Expected.SchemaXml)))
            throw new InvalidDataException("Invalid object mutation request");
        return req;
    }

    private static bool CanonicalRevision(string? revision) =>
        revision is { Length: 64 } && revision.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');

    private static bool ValidPageTypeName(string? name) => name is { Length: > 0 } &&
        name.EnumerateRunes().All(rune => !rune.IsBmp || XmlConvert.IsXmlChar((char)rune.Value));

    private static bool CanonicalId(string? id) => id is { Length: > 0 and <= 20 } && PackageArguments.CanonicalId(id);

    private static bool BoundedXml(string? xml) => !string.IsNullOrEmpty(xml) && !xml.Contains('\0') && Encoding.UTF8.GetByteCount(xml) <= XmlBytes;

    private static bool Matches(XmDoc doc, string root, string formUrl, string id) =>
        unchecked((ulong)doc.DocID).ToString(CultureInfo.InvariantCulture) == id && doc.FormUrl == formUrl && doc.TopElem.Name == root;

    private static string Failure(Request request, string id, string phase, string status, string code, string message) =>
        request.Mode == "trash" ? JsonSerializer.Serialize(new { ok = false, id, phase, deleteStatus = status, error = new { code, message } }) :
            JsonSerializer.Serialize(new { ok = false, id, phase, writeStatus = status, error = new { code, message } });
}
