using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Datex.Core;
using Datex.Global;
using Datex.Global.refs.xhttp;

namespace BorisType.CliTransport;

internal static class ObjectMutationEndpoint
{
    private const string Library = "x-local://components/bt_cli_transport_v1/spxml/objects.bs";
    private const int XmlBytes = 256 * 1024;
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };
    private sealed record Snapshot(string FormUrl, string Xml, string SchemaXml);
    private sealed record Request(string Mode, string Id, string FormUrl, string? Xml, bool? DryRun, Snapshot? Expected);

    // Client-supplied XML paths, validated nodes, user IDs or native method names
    // are deliberately absent. The native reader rebuilds its plan from the XML.
    internal static string Run(DatexGlobal scope, JsonElement input)
    {
        var req = input.Deserialize<Request>(Json) ?? throw new InvalidDataException();
        if (req.Mode is not ("create" or "replace" or "patch" or "trash") || req.FormUrl is not { Length: > 0 and <= 2048 } ||
            (req.Mode == "create" ? req.Id != "" || req.Expected != null :
                !CanonicalId(req.Id) || req.Expected == null || req.Expected.FormUrl != req.FormUrl ||
                !BoundedXml(req.Expected.Xml) || !BoundedXml(req.Expected.SchemaXml)) ||
            (req.Mode == "trash" ? req.Xml != null : !BoundedXml(req.Xml)) ||
            (req.Mode == "patch") != req.DryRun.HasValue)
            throw new InvalidDataException("Invalid object mutation request");

        ObjectReadEndpoint.FormData? form;
        try { form = ObjectReadEndpoint.FetchForm(scope, req.FormUrl, false); }
        catch (UnauthorizedAccessException)
        {
            return Failure(req, req.Id, "validate", "not_attempted", "FormUnavailable", "Expected a registered document form");
        }
        if (form == null)
            return Failure(req, req.Id, "validate", "not_attempted", "OutputLimit", "Form XML exceeds 256 KiB");
        if (form.IsCatalog || form.Url != req.FormUrl)
            return Failure(req, req.Id, "validate", "not_attempted", "FormUnavailable", "Expected a registered document form");
        var root = form.Root;

        // Re-serialize the validated request, so JSON deserializers in C# and
        // BorisScript cannot disagree on a duplicate, case variant or extra field.
        var json = JsonSerializer.Serialize(req, Json);
        if (req.Mode == "trash")
            return (string)scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [Library, "BtTrashHttpObject", json, root], typeof(string));

        if (scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [Library, "BtPrepareHttpMutation", json, root], typeof(IntPtr))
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
            if (!Matches(candidate, root, req.FormUrl, id)) throw new InvalidDataException("Candidate identity mismatch");
            try { candidate.Save(); }
            catch (Exception) { return Failure(req, id, "save", "unknown", "PlatformError", "Save outcome unknown. Check the document before retrying"); }
            try
            {
                using var stored = scope.OpenDoc(candidate.DocID);
                if (!Matches(stored, root, req.FormUrl, id)) throw new InvalidDataException();
                var xml = stored.TopElem.Xml;
                if (!BoundedXml(xml)) return Failure(req, id, "readback", "saved", "OutputLimit", "Saved XML exceeds 256 KiB");
                return req.Mode == "patch"
                    ? JsonSerializer.Serialize(new { ok = true, id, formUrl = req.FormUrl, root, xml, changed = true, dryRun = false, writeStatus = "saved" })
                    : JsonSerializer.Serialize(new { ok = true, id, formUrl = req.FormUrl, root, xml, writeStatus = "saved" });
            }
            catch (Exception) { return Failure(req, id, "readback", "saved", "PlatformError", "Save returned successfully but readback failed"); }
        }
        finally { DatexGlobalEssentials.FreeGlobalEnvObject(state); }
    }

    private static bool CanonicalId(string? id) => id is { Length: > 0 and <= 20 } && id[0] != '0' &&
        ulong.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out _);

    private static bool BoundedXml(string? xml) => !string.IsNullOrEmpty(xml) && Encoding.UTF8.GetByteCount(xml) <= XmlBytes;

    private static bool Matches(XmDoc doc, string root, string formUrl, string id) =>
        unchecked((ulong)doc.DocID).ToString(CultureInfo.InvariantCulture) == id && doc.FormUrl == formUrl && doc.TopElem.Name == root;

    private static string Failure(Request request, string id, string phase, string status, string code, string message) =>
        request.Mode == "trash" ? JsonSerializer.Serialize(new { ok = false, id, phase, deleteStatus = status, error = new { code, message } }) :
            JsonSerializer.Serialize(new { ok = false, id, phase, writeStatus = status, error = new { code, message } });
}
