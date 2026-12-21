using Microsoft.AspNetCore.Http;

namespace BorisType.CliTransport;

public sealed partial class Mapping
{
    private const string VersionHeader = "X-BorisType-Transport";

    public static Func<HttpContext, RequestDelegate, Task> CreateHandlerV3(
        Func<string, string[]?, CancellationToken, Task<IDisposable>> reserve,
        SemaphoreSlim warmup, SemaphoreSlim uploads, Func<object>? diagnostics)
    {
        TransportRelease.Reserve = reserve;
        TransportRelease.Warmup = warmup;
        TransportRelease.Uploads = uploads;
        return (context, next) => Handle(context, next, diagnostics);
    }

    private static async Task Handle(HttpContext context, RequestDelegate next, Func<object>? diagnostics)
    {
        var request = context.Request;
        var response = context.Response;
        var route = request.Path.StartsWithSegments(TransportRelease.Prefix, out var suffix) ? suffix : PathString.Empty;
        if (route == "/system/info")
        {
            await SystemInfoEndpoint.Handle(context);
            return;
        }
        if (route == "/status")
        {
            response.Headers[VersionHeader] = "1";
            response.Headers.CacheControl = "no-store";
            if (!HttpMethods.IsGet(request.Method)) { response.Headers.Allow = "GET"; response.StatusCode = 405; return; }
            if (request.QueryString.HasValue) { response.StatusCode = 400; return; }
            int status;
            try { status = await AdminAccess.CheckAsync(request); }
            catch (Exception) { status = 503; }
            if (status != 204)
            {
                if (status == 401) response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
                response.StatusCode = status;
                return;
            }
            var filesRoot = FileEndpoint.RootUrl;
            var transportId = TransportRelease.TransportId;
            var buildId = TransportRelease.BuildId;
            await response.WriteAsJsonAsync(new { filesRoot, transportId, buildId, runtime = diagnostics?.Invoke() }, context.RequestAborted);
            return;
        }
        if (route == "/objects/apply")
        {
            await ObjectEndpoint.Handle(context);
            return;
        }
        if (route == "/objects/read")
        {
            await ObjectReadEndpoint.Handle(context);
            return;
        }
        if (route == "/files")
        {
            await FileEndpoint.Handle(context);
            return;
        }
        if (PlatformEndpoint.Find(route) is { } operation)
        {
            await PlatformEndpoint.Handle(context, operation);
            return;
        }
        await next(context);
    }
}
