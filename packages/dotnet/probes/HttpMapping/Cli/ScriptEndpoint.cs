using System.Text.RegularExpressions;
using Datex.Global;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace BorisType.CliTransport;

internal static class ScriptEndpoint
{
    private const string Commands = "x-local://components/bt_cli_transport_v1/spxml/commands/";

    internal static async Task Handle(HttpContext context, string suffix)
    {
        var request = context.Request;
        var response = context.Response;
        response.Headers["X-BorisType-Scripts"] = "1";
        response.Headers.CacheControl = "no-store";
        if (!HttpMethods.IsPost(request.Method)) { response.Headers.Allow = "POST"; response.StatusCode = 405; return; }
        if (!Regex.IsMatch(suffix, @"\A/[0-9a-f]{64}\z") || request.QueryString.HasValue ||
            request.Headers.ContainsKey("Content-Encoding") || context.Features.Get<IHttpRequestBodyDetectionFeature>()?.CanHaveBody == true)
        { response.StatusCode = 400; return; }
        string? result = null;
        try
        {
            var status = AdminAccess.Check(request, (scope, actor) =>
            {
                var url = Commands + suffix[1..] + ".bs";
                var path = (string)scope.Invoke(BmCallType.Method, "UrlToFilePath", [url], typeof(string));
                if (!Path.IsPathFullyQualified(path)) throw new InvalidOperationException();
                TransferFiles.CheckAncestors(path);
                if (!File.Exists(path)) { response.StatusCode = 404; return; }
                AdminAccess.BindAuthor(scope, actor);
                try
                {
                    result = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [url, "BtCliExecute"], typeof(string)) as string;
                    if (result is null || result.Length > 256 * 1024) throw new InvalidDataException();
                }
                catch (Exception) { result = null; response.StatusCode = 502; }
            });
            if (status != 204)
            {
                if (status == 401) response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
                response.StatusCode = status;
                return;
            }
        }
        catch (Exception) { response.StatusCode = 503; return; }
        if (result is null) return;
        response.ContentType = "application/json; charset=utf-8";
        await response.WriteAsync(result, context.RequestAborted);
    }
}
