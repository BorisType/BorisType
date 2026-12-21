using System.Text;
using Datex.Core;
using Datex.Global;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace BorisType.CliTransport;

internal static class SystemInfoEndpoint
{
    private const int MaxReportBytes = 256 * 1024;
    private static readonly UTF8Encoding Utf8 = new(false, true);

    internal static async Task Handle(HttpContext context)
    {
        var request = context.Request;
        var response = context.Response;
        response.Headers["X-BorisType-System-Info"] = "1";
        response.Headers.CacheControl = "no-store";
        if (!HttpMethods.IsGet(request.Method)) { response.Headers.Allow = "GET"; response.StatusCode = 405; return; }
        if (request.QueryString.HasValue || context.Features.Get<IHttpRequestBodyDetectionFeature>()?.CanHaveBody == true)
        { response.StatusCode = 400; return; }

        string? report = null;
        try
        {
            var status = await AdminAccess.CheckAsync(request, (scope, actor) =>
            {
                AdminAccess.BindAuthor(scope, actor);
                report = Collect(scope);
            });
            if (status != 204)
            {
                if (status == 401) response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
                response.StatusCode = status;
                return;
            }
            if (string.IsNullOrWhiteSpace(report)) { response.StatusCode = 502; return; }
            if (Utf8.GetByteCount(report) > MaxReportBytes) { response.StatusCode = 422; return; }
        }
        catch (EncoderFallbackException) { response.StatusCode = 502; return; }
        catch (Exception) { response.StatusCode = 503; return; }
        await response.WriteAsJsonAsync(report, context.RequestAborted);
    }

    private static string? Collect(DatexGlobal scope)
    {
        if (scope.Invoke(BmCallType.GetProperty, "tools_report", null, typeof(IntPtr)) is not IntPtr library || library == IntPtr.Zero)
            throw new InvalidOperationException("Report library unavailable");
        try { return scope.Invoke(BmCallType.Method, "gather_system_info", [], typeof(string), library) as string; }
        finally { DatexGlobalEssentials.FreeGlobalEnvObject(library); }
    }
}
