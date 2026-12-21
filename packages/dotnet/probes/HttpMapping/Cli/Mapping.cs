using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http;

namespace BorisType.CliTransport;

public sealed partial class Mapping
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record GenerationCall([property: JsonRequired] string Action, [property: JsonRequired] string Generation,
        [property: JsonRequired] bool Apply, [property: JsonRequired] string BuildId);

    private const string VersionHeader = "X-BorisType-Transport";

    public static Func<HttpContext, RequestDelegate, Task> CreateHandlerV4(
        Func<string, string[]?, HttpContext, Task<IDisposable?>> reserve,
        SemaphoreSlim warmup, SemaphoreSlim uploads, Func<string, string, bool, object>? diagnostics)
    {
        TransportRelease.Reserve = reserve;
        TransportRelease.Warmup = warmup;
        TransportRelease.Uploads = uploads;
        return (context, next) => Handle(context, next, diagnostics);
    }

    private static async Task Handle(HttpContext context, RequestDelegate next, Func<string, string, bool, object>? diagnostics)
    {
        var request = context.Request;
        var response = context.Response;
        var route = request.Path.StartsWithSegments(TransportRelease.Prefix, out var suffix) ? suffix : PathString.Empty;
        if (route == "/system/info")
        {
            await SystemInfoEndpoint.Handle(context);
            return;
        }
        if (route == "/status" || route == "/diagnostics" || route == "/generations")
        {
            response.Headers[VersionHeader] = "1";
            response.Headers.CacheControl = "no-store";
            bool manage = route == "/generations";
            if (manage ? !HttpMethods.IsPost(request.Method) : !HttpMethods.IsGet(request.Method))
            { response.Headers.Allow = manage ? "POST" : "GET"; response.StatusCode = 405; return; }
            if (manage && (!request.HasJsonContentType() || request.Headers.ContainsKey("Content-Encoding") ||
                request.ContentLength is null or < 1 or > 1024))
            { response.StatusCode = 400; return; }
            if (request.QueryString.HasValue) { response.StatusCode = 400; return; }
            int status;
            try { status = await AdminAccess.CheckAsync(request, diagnosticsOnly: route == "/diagnostics"); }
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
            if (route == "/diagnostics" && diagnostics != null)
            {
                await response.WriteAsJsonAsync(new { transportId, buildId, warmup = AdminAccess.Warmup.State,
                    failedLibrary = AdminAccess.Warmup.FailedLibrary, metrics = diagnostics("diagnostics", "", false) }, context.RequestAborted);
                return;
            }
            if (manage)
            {
                GenerationCall? call;
                try { call = await request.ReadFromJsonAsync<GenerationCall>(context.RequestAborted); }
                catch (JsonException) { response.StatusCode = 400; return; }
                if (diagnostics == null || call?.Generation == null || call.Action is not ("disable" or "enable" or "prune"))
                { response.StatusCode = 400; return; }
                if (call.BuildId != buildId) { response.StatusCode = 409; return; }
                context.RequestAborted.ThrowIfCancellationRequested();
                var result = diagnostics(call.Action, call.Generation, call.Apply);
                await response.WriteAsJsonAsync(new { transportId, buildId, result }, context.RequestAborted);
                return;
            }
            await response.WriteAsJsonAsync(new { filesRoot, transportId, buildId, runtime = diagnostics?.Invoke("status", "", false) }, context.RequestAborted);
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
