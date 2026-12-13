using System.Reflection;
using System.Runtime.Loader;
using Datex.XHTTP;
using logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Websoft.Commons;

namespace BorisType.CliLoader;

public sealed class Loader : IDatexHttpMapping
{
    private static Dispatcher? dispatcher;
    private static bool hot;

    // Called by component.js before HCM builds the HTTP pipeline.
    public static bool Register(string component, string version, string buildId)
    {
        if (dispatcher != null) return true;
        var initial = new Dispatcher(Load(component, version, buildId, "startup"));
        if (!Middleware.RegisterAspNetMapping(typeof(Loader).Assembly.FullName!, typeof(Loader).FullName!)) return false;
        dispatcher = initial;
        return true;
    }

    internal static bool IsRpc(HttpRequest request) =>
        request.Path == "/api/spxml/CallMethod" && HttpMethods.IsPost(request.Method) &&
        request.ContentType == "application/vnd.boristype.call.v1+json";

    public (bool, Exception?) Initialize(IApplicationBuilder app, IEndpointRouteBuilder endpoints, Dictionary<string, object> settings, clog log)
    {
        var serving = dispatcher ?? throw new InvalidOperationException("Missing CLI release");
        app.Use((HttpContext context, RequestDelegate next) =>
        {
            var path = context.Request.Path;
            if (path.StartsWithSegments("/api/boristype") ||
                IsRpc(context.Request) ||
                path == "/spxml_web/main.htm" && context.Request.Headers.Accept == "application/vnd.boristype.call.v1+json")
                return serving.Dispatch(context, next);
            return next(context);
        });
        return (true, null);
    }

    // Only the installer invokes this method, under its installation lock after verifying the selected release.
    public static string Activate(string component, string version, string buildId)
    {
        if (dispatcher != null) return dispatcher.Replace(Load(component, version, buildId, hot ? "hot" : "startup"));
        // A pre-loader middleware would answer v1 before a late endpoint and split the API across two builds.
        if (AppDomain.CurrentDomain.GetAssemblies().Any(a => a.GetName().Name?.StartsWith("BorisType.CliTransport.V", StringComparison.Ordinal) == true))
            return "restart_required";
        var serving = new Dispatcher(Load(component, version, buildId, "hot"));
        HotRegistration.Install(context => serving.Dispatch(context, NotFound),
            context => serving.Dispatch(context, HotRegistration.NativeCall));
        hot = true;
        dispatcher = serving;
        return "active";
    }

    private static Task NotFound(HttpContext context)
    {
        context.Response.StatusCode = StatusCodes.Status404NotFound;
        return Task.CompletedTask;
    }

    private static Release Load(string component, string version, string buildId, string registration)
    {
        if (!Version.TryParse(version, out var number) || number.ToString(3) != version || !Guid.TryParseExact(buildId, "D", out var expected))
            throw new InvalidDataException("Invalid CLI release");
        var name = "BorisType.CliTransport.V" + version;
        var path = Path.Combine(component, "releases", version, name + ".dll");
        var assembly = AssemblyLoadContext.Default.LoadFromAssemblyPath(path);
        if (assembly.GetName().Name != name || assembly.ManifestModule.ModuleVersionId != expected)
            throw new InvalidDataException("CLI release identity mismatch");
        var type = assembly.GetType("BorisType.CliTransport.Mapping", throwOnError: true)!;
        var create = type.GetMethod("CreateHandler")!.CreateDelegate<Func<string, Func<HttpContext, RequestDelegate, Task>>>();
        var retire = type.GetMethod("TryRetire")!.CreateDelegate<Func<bool>>();
        return new(number, expected, create(registration), retire);
    }
}
