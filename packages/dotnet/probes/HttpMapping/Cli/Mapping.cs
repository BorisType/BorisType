using Datex.XHTTP;
using logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Websoft.Commons;

namespace BorisType.CliTransport;

public sealed class Mapping : IDatexHttpMapping
{
    private const string VersionHeader = "X-BorisType-Transport";

    public static bool Register() => Middleware.RegisterAspNetMapping(typeof(Mapping).Assembly.FullName!, typeof(Mapping).FullName!);

    public static bool RegisterCompiled(string expectedBuildId) =>
        Guid.TryParse(expectedBuildId, out var expected) && expected == typeof(Mapping).Module.ModuleVersionId && Register();

    public (bool, Exception?) Initialize(IApplicationBuilder app, IEndpointRouteBuilder endpoints, Dictionary<string, object> settings, clog log)
    {
        app.Use((HttpContext context, RequestDelegate next) => Handle(context, next, null));
        return (true, null);
    }

    public static Func<HttpContext, RequestDelegate, Task> CreateHandler(
        Func<string, int, SemaphoreSlim> gate, Func<object> diagnostics)
    {
        TransportRelease.Gate = gate;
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
        // The shared loader still recognizes RPC for older generations. Never
        // forward a request for this generation to the native SP-XML handler.
        const string legacy = "application/vnd.boristype.call.v1+json";
        if ((request.Path == "/api/spxml/CallMethod" && request.ContentType == legacy) ||
            (request.Path == "/spxml_web/main.htm" && request.Headers.Accept == legacy))
        {
            response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
        await next(context);
    }
}
