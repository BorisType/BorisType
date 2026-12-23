using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Datex.Core;
using Datex.Global;
using Datex.Global.refs.xhttp;
using Microsoft.AspNetCore.Http;

namespace BorisType.CliTransport;

internal static class ObjectEndpoint
{
    private static readonly string Library = TransportRelease.LibraryRoot + "objects.bs";
    static ObjectEndpoint() { }
    private const int XmlLimit = 256 * 1024;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    // Apply and mutate both prepare a whole document and save it after checking its snapshot.
    internal const string Writes = "objects";

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record ApplyCall(
        [property: JsonRequired] string ObjectType, [property: JsonRequired] string Id,
        [property: JsonRequired] bool DryRun, [property: JsonRequired] string Xml);

    internal static async Task Handle(HttpContext http)
    {
        var request = http.Request;
        var response = http.Response;
        response.Headers["X-BorisType-Objects"] = "1";
        response.Headers["X-BorisType-Dispatch"] = "not-attempted";
        response.Headers.CacheControl = "no-store";
        if (!HttpMethods.IsPost(request.Method))
        { response.Headers.Allow = "POST"; response.StatusCode = 405; return; }
        if (request.QueryString.HasValue || !request.HasJsonContentType() || request.Headers.ContainsKey("Content-Encoding"))
        { response.StatusCode = 400; return; }
        if (request.ContentLength is null) { response.StatusCode = 411; return; }
        if (request.ContentLength > 6 * XmlLimit + 2048) { response.StatusCode = 413; return; }

        ApplyCall? call;
        try { call = await request.ReadFromJsonAsync<ApplyCall>(http.RequestAborted); }
        catch (JsonException) { response.StatusCode = 400; return; }
        if (call?.ObjectType is null || call.Id is null ||
            !Regex.IsMatch(call.ObjectType, @"\A[a-zA-Z_][a-zA-Z0-9_]{0,127}\z") ||
            !Regex.IsMatch(call.Id, @"\A[1-9][0-9]{0,19}\z") ||
            !ulong.TryParse(call.Id, NumberStyles.None, CultureInfo.InvariantCulture, out _) ||
            string.IsNullOrEmpty(call.Xml) || Utf8.GetByteCount(call.Xml) > XmlLimit)
        { response.StatusCode = 400; return; }

        string? receipt = null;
        try
        {
            using var held = await TransportRelease.Reserve(Writes, [call.Id], http);
            if (held == null) return;
            int status = await AdminAccess.CheckAsync(request, (scope, actor) =>
            {
                AdminAccess.BindAuthor(scope, actor);
                response.Headers.Remove("X-BorisType-Dispatch");
                receipt = Apply(scope, call);
            });
            if (status != 204)
            {
                if (status == 401) response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
                response.StatusCode = status;
                return;
            }
        }
        catch (OperationCanceledException) when (http.RequestAborted.IsCancellationRequested) { return; }
        catch (Exception) { response.StatusCode = 503; return; }
        if (receipt is null) return;
        response.ContentType = "application/json; charset=utf-8";
        await response.WriteAsync(receipt, http.RequestAborted);
    }

    private static string Apply(DatexGlobal scope, ApplyCall call)
    {
        var args = new object[] { Library, "BtCliPrepare", call.Xml, call.ObjectType, call.Id, call.DryRun };
        if (scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", args, typeof(IntPtr)) is not IntPtr state || state == IntPtr.Zero)
            throw new InvalidOperationException("Missing prepared object");
        try
        {
            if (scope.Invoke(BmCallType.GetProperty, "needsSave", null, typeof(bool), state) is not bool needsSave)
                throw new InvalidOperationException("Missing save decision");
            if (scope.Invoke(BmCallType.GetProperty, "needsTrash", null, typeof(bool), state) is not bool needsTrash)
                throw new InvalidOperationException("Missing trash decision");
            if (needsTrash)
            {
                if (call.DryRun || needsSave) throw new InvalidOperationException("Invalid trash decision");
                try { return (string)scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [Library, "BtCliTrash", state], typeof(string)); }
                catch (Exception) { return Failure(call, "trash", "unknown", "Trash outcome unknown. Check the object before retrying"); }
            }
            if (!needsSave)
                return (string)scope.Invoke(BmCallType.GetProperty, "receipt", null, typeof(string), state);
            if (call.DryRun) throw new InvalidOperationException("Save requested during preview");
            if (scope.Invoke(BmCallType.GetProperty, "candidate", null, typeof(IntPtr), state) is not IntPtr ptr || ptr == IntPtr.Zero)
                throw new InvalidOperationException("Missing prepared document");
            using var doc = new XmDoc(ptr, IntPtr.Zero, scope.EnvPtr, scope.SourceInfoPtr);
            if (unchecked((ulong)doc.DocID).ToString(CultureInfo.InvariantCulture) != call.Id || doc.TopElem.Name != call.ObjectType)
                throw new InvalidOperationException("Prepared identity mismatch");
            try { doc.Save(); }
            catch (Exception) { return Failure(call, "save", "unknown", "Save outcome unknown. Check the object before retrying"); }
            try { return (string)scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [Library, "BtCliReadback", state], typeof(string)); }
            catch (Exception) { return Failure(call, "readback", "saved", "Save returned successfully but readback failed"); }
        }
        finally { DatexGlobalEssentials.FreeGlobalEnvObject(state); }
    }

    private static string Failure(ApplyCall call, string phase, string writeStatus, string error) =>
        JsonSerializer.Serialize(new { ok = false, id = call.Id, objectType = call.ObjectType, dryRun = call.DryRun,
            changed = true, status = "error", phase, writeStatus, error });
}
