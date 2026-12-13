using System.Text.Json;
using System.Xml;
using Datex.XHTTP;
using logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Websoft.Commons;

namespace BorisType.CliTransport;

public sealed class Mapping : IDatexHttpMapping
{
    internal const string Media = "application/vnd.boristype.call.v1+json";
    private const int MaxBytes = 32 * 1024 * 1024;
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
            try { status = AdminAccess.Check(request); }
            catch (Exception) { status = 503; }
            if (status != 204)
            {
                if (status == 401) response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
                response.StatusCode = status;
                return;
            }
            var filesRoot = FileEndpoint.RootUrl;
            var version = TransportRelease.Version;
            var buildId = TransportRelease.BuildId;
            // Released v1 clients compare a dotted package version. Keep their three-field response.
            response.Headers.Vary = "Accept";
            if (version == 1 && request.Headers.Accept != "application/vnd.boristype.status+json")
                await response.WriteAsJsonAsync(new { filesRoot, version = "2.0.12", buildId }, context.RequestAborted);
            else
                await response.WriteAsJsonAsync(new { filesRoot, version, buildId, runtime = diagnostics?.Invoke() }, context.RequestAborted);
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
        var login = request.Path == "/spxml_web/main.htm" && HttpMethods.IsGet(request.Method) && request.Headers.Accept == Media;
        var call = request.Path == "/api/spxml/CallMethod" && HttpMethods.IsPost(request.Method) && request.ContentType == Media;
        if (!login && !call)
        {
            await next(context);
            return;
        }
        response.Headers[VersionHeader] = "1";
        response.Headers.CacheControl = "no-store";
        int admission;
        try { admission = AdminAccess.Check(request); }
        catch (Exception) { admission = StatusCodes.Status503ServiceUnavailable; }
        if (admission != StatusCodes.Status204NoContent)
        {
            if (admission == StatusCodes.Status401Unauthorized)
                response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
            response.StatusCode = admission;
            return;
        }
        if (login)
        {
            await next(context);
            return;
        }
        if (request.QueryString.HasValue || request.Headers.ContainsKey("Content-Encoding"))
        { response.StatusCode = 400; return; }
        if (request.ContentLength is null) { response.StatusCode = 411; return; }
        if (request.ContentLength > MaxBytes) { response.StatusCode = 413; return; }

        MemoryStream translated;
        try
        {
            using var doc = await JsonDocument.ParseAsync(request.Body, cancellationToken: context.RequestAborted);
            translated = Wire.ToNative(doc.RootElement);
        }
        catch (Exception e) when (e is JsonException or XmlException or InvalidOperationException or ArgumentException
                                  or InvalidDataException or KeyNotFoundException)
        { response.StatusCode = 400; return; }

        using var nativeRequest = translated;
        using var nativeResponse = new LimitedBuffer(MaxBytes);
        var originalRequest = request.Body;
        var originalLength = request.ContentLength;
        var originalResponse = response.Body;
        try
        {
            // Keep host, path, Authorization and the native WebSoft request pipeline intact.
            request.Body = nativeRequest;
            request.ContentType = "application/soap+xml; charset=UTF-8";
            request.ContentLength = nativeRequest.Length;
            response.Body = nativeResponse;
            await next(context);
        }
        finally
        {
            response.Body = originalResponse;
            request.Body = originalRequest;
            request.ContentType = Media;
            request.ContentLength = originalLength;
        }

        var nativeStatus = response.StatusCode;
        var nativeMedia = response.ContentType?.Split(';', 2)[0].Trim();
        bool allowStandaloneFault = nativeStatus == 500 && string.Equals(nativeMedia, "application/soap+xml", StringComparison.OrdinalIgnoreCase);
        response.ContentLength = null;
        response.Headers.Remove("Content-Encoding");
        response.Headers.Remove("ETag");
        response.Headers.Remove("Set-Cookie");
        response.Headers.CacheControl = "no-store";
        response.Headers[VersionHeader] = "1";
        response.ContentType = Media;
        if (nativeStatus is 401 or 403) return;
        nativeResponse.Position = 0;
        object payload;
        try { payload = Wire.FromNative(nativeResponse, allowStandaloneFault); }
        catch (Exception e) when (e is XmlException or InvalidDataException or InvalidOperationException or ArgumentException)
        {
            if (nativeStatus is >= 200 and < 300) response.StatusCode = 502;
            payload = new { error = nativeStatus is >= 200 and < 300 ? "UnsupportedNativeResult" : "NativeRequestFailed" };
        }
        await JsonSerializer.SerializeAsync(response.Body, payload, cancellationToken: context.RequestAborted);
    }

    private sealed class LimitedBuffer(int limit) : MemoryStream
    {
        private void Check(int count)
        {
            if (Position + count > limit) throw new InvalidDataException("Native RPC response exceeds limit");
        }
        public override void Write(byte[] buffer, int offset, int count) { Check(count); base.Write(buffer, offset, count); }
        public override void Write(ReadOnlySpan<byte> buffer) { Check(buffer.Length); base.Write(buffer); }
        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken ct)
        { Check(count); return base.WriteAsync(buffer, offset, count, ct); }
        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken ct = default)
        { Check(buffer.Length); return base.WriteAsync(buffer, ct); }
    }
}
