using System.Globalization;
using System.Security.Cryptography;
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
    private const string Library = "x-local://components/bt_cli_transport_v1/spxml/objects.bs";
    private const string Deployment = "x-local://wt/bt-startup-objects/";
    private const int XmlLimit = 256 * 1024;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private static readonly SemaphoreSlim Writes = new(1, 1);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record ApplyCall(
        [property: JsonRequired] string ObjectType, [property: JsonRequired] string Id,
        [property: JsonRequired] bool DryRun, string? Sha256 = null, string? Xml = null);

    internal static async Task Handle(HttpContext http)
    {
        var request = http.Request;
        var response = http.Response;
        response.Headers["X-BorisType-Objects"] = "1";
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
            !ulong.TryParse(call.Id, NumberStyles.None, CultureInfo.InvariantCulture, out _))
        { response.StatusCode = 400; return; }

        if (call.DryRun ? call.Sha256 != null || string.IsNullOrEmpty(call.Xml) || Utf8.GetByteCount(call.Xml) > XmlLimit
                        : call.Xml != null || call.Sha256 is null || !Regex.IsMatch(call.Sha256, @"\A[0-9a-f]{64}\z"))
        { response.StatusCode = 400; return; }

        string? receipt = null;
        await Writes.WaitAsync(http.RequestAborted);
        try
        {
            int status = AdminAccess.Check(request, (scope, actor) =>
            {
                string xml;
                try { xml = call.DryRun ? call.Xml! : ReadDeclaration(scope, call); }
                catch (FileNotFoundException) { response.StatusCode = 404; return; }
                catch (DirectoryNotFoundException) { response.StatusCode = 404; return; }
                catch (InvalidDataException) { response.StatusCode = 409; return; }
                catch (DecoderFallbackException) { response.StatusCode = 409; return; }
                AdminAccess.BindAuthor(scope, actor);
                receipt = Apply(scope, xml, call);
            });
            if (status != 204)
            {
                if (status == 401) response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
                response.StatusCode = status;
                return;
            }
        }
        catch (UnauthorizedAccessException) { response.StatusCode = 403; return; }
        catch (Exception) { response.StatusCode = 503; return; }
        finally { Writes.Release(); }
        if (receipt is null) return;
        response.ContentType = "application/json; charset=utf-8";
        await response.WriteAsync(receipt, http.RequestAborted);
    }

    private static byte[] ReadBounded(string path, int limit)
    {
        TransferFiles.CheckAncestors(path);
        using var stream = File.OpenRead(path);
        if (stream.Length < 1 || stream.Length > limit) throw new InvalidDataException();
        var bytes = new byte[(int)stream.Length];
        stream.ReadExactly(bytes);
        if (stream.ReadByte() != -1) throw new InvalidDataException();
        return bytes;
    }

    private static string ReadDeclaration(DatexGlobal scope, ApplyCall call)
    {
        var root = scope.Invoke(BmCallType.Method, "UrlToFilePath", [Deployment], typeof(string)) as string;
        if (root is null || !Path.IsPathFullyQualified(root)) throw new InvalidOperationException();
        var init = Utf8.GetString(ReadBounded(Path.Combine(root, "init.xml"), 65536));
        var release = Regex.Match(init, @"<!-- btc: startup objects ([0-9a-f]{64}) -->\s*\z");
        if (!release.Success) throw new InvalidDataException();
        var bytes = ReadBounded(Path.Combine(root, release.Groups[1].Value, "objects", TransferFiles.Segment(call.ObjectType), call.Id + ".xml"), XmlLimit);
        if (!SHA256.HashData(bytes).AsSpan().SequenceEqual(Convert.FromHexString(call.Sha256!)))
            throw new InvalidDataException();
        return Utf8.GetString(bytes.AsSpan().StartsWith(Encoding.UTF8.Preamble) ? bytes.AsSpan(3) : bytes);
    }

    private static string Apply(DatexGlobal scope, string xml, ApplyCall call)
    {
        var args = new object[] { Library, "BtCliPrepare", xml, call.ObjectType, call.Id, call.DryRun };
        if (scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", args, typeof(IntPtr)) is not IntPtr state || state == IntPtr.Zero)
            throw new InvalidOperationException("Missing prepared object");
        try
        {
            if (scope.Invoke(BmCallType.GetProperty, "needsSave", null, typeof(bool), state) is not bool needsSave)
                throw new InvalidOperationException("Missing save decision");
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
