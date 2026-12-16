using System.Runtime.Loader;
using System.Text.Json;
using Datex.XHTTP;
using logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Websoft.Commons;
using Handler = System.Func<Microsoft.AspNetCore.Http.HttpContext, Microsoft.AspNetCore.Http.RequestDelegate, System.Threading.Tasks.Task>;

namespace BorisType.CliLoader;

public sealed class Loader : IDatexHttpMapping
{
    private static Dispatcher? dispatcher;
    private static readonly int Revision = typeof(Loader).Assembly.GetName().Version!.Major;

    // Directory enumeration only reads descriptors. Transport code and BS are loaded on first use.
    public static bool Register(string component, string expectedBuildId)
    {
        if (dispatcher != null) return true;
        if (typeof(Loader).Module.ModuleVersionId.ToString("D") != expectedBuildId) return false;
        var initial = Discover(component, "startup");
        if (!Middleware.RegisterAspNetMapping(typeof(Loader).Assembly.FullName!, typeof(Loader).FullName!)) return false;
        dispatcher = initial;
        return true;
    }

    internal static bool IsRpc(HttpRequest request) =>
        request.Path == "/api/spxml/CallMethod" && HttpMethods.IsPost(request.Method) &&
        request.ContentType == "application/vnd.boristype.call.v1+json";

    public (bool, Exception?) Initialize(IApplicationBuilder app, IEndpointRouteBuilder endpoints, Dictionary<string, object> settings, clog log)
    {
        var serving = dispatcher ?? throw new InvalidOperationException("Missing CLI loader");
        app.Use((HttpContext context, RequestDelegate next) =>
        {
            var path = context.Request.Path;
            if (path.StartsWithSegments("/api/boristype") || IsRpc(context.Request) ||
                path == "/spxml_web/main.htm" && context.Request.Headers.Accept == "application/vnd.boristype.call.v1+json")
                return serving.Dispatch(context, next);
            return next(context);
        });
        return (true, null);
    }

    // Called only under the component installation lock, after publication of the immutable directory.
    // Numeric SDKs resolve Activate by name via reflection. Keep its signature unambiguous.
    public static string Activate(string component, int version) => ActivateBuild(component, "v" + version);

    public static string ActivateBuild(string component, string key)
    {
        if (!TransportManifest.IsId(key) && !TransportManifest.IsLegacy(key))
            throw new InvalidDataException("Invalid CLI transport key");
        if (dispatcher == null)
        {
            if (AppDomain.CurrentDomain.GetAssemblies().Any(a => a.GetName().Name?.StartsWith("BorisType.CliTransport.V", StringComparison.Ordinal) == true))
                return "restart_required";
            var serving = Discover(component, "hot");
            HotRegistration.Install(context => serving.Dispatch(context, NotFound),
                context => serving.Dispatch(context, HotRegistration.NativeCall));
            dispatcher = serving;
        }
        else Add(dispatcher, component, key);
        return "active";
    }

    private static Task NotFound(HttpContext context)
    {
        context.Response.StatusCode = StatusCodes.Status404NotFound;
        return Task.CompletedTask;
    }

    private static Dispatcher Discover(string component, string registration)
    {
        var serving = new Dispatcher { Registration = registration };
        foreach (var key in Installed(component))
            Add(serving, component, key);
        return serving;
    }

    private static IEnumerable<string> Installed(string component) =>
        Directory.EnumerateDirectories(Path.Combine(component, "transports"))
            .Select(path => Path.GetFileName(path))
            .Where(key => TransportManifest.IsId(key) || TransportManifest.IsLegacy(key));

    private static void Add(Dispatcher serving, string component, string key)
    {
        var directory = Path.Combine(component, "transports", key);
        if (File.Exists(Path.Combine(directory, "disabled")))
        {
            serving.Disable(key);
            return;
        }
        try
        {
            var manifest = TransportManifest.Read(directory, key);
            serving.Add(key, manifest.BuildId, () =>
            {
                manifest.Verify(directory);
                var assembly = AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(directory, manifest.AssemblyName + ".dll"));
                if (assembly.GetName().Name != manifest.AssemblyName || assembly.ManifestModule.ModuleVersionId != manifest.BuildId)
                    throw new InvalidDataException("CLI release identity mismatch");
                var type = assembly.GetType("BorisType.CliTransport.Mapping", throwOnError: true)!;
                var create = type.GetMethod("CreateHandler")!.CreateDelegate<Func<Func<string, int, SemaphoreSlim>, Func<object>, Handler>>();
                return create(serving.Gate, () => Diagnostics(component, serving, manifest.Version.HasValue));
            });
        }
        catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException or JsonException)
        {
            // Isolate a bad descriptor. Its URL returns 503 and cannot trigger a new installation.
            serving.Add(key, Guid.Empty, () => throw new InvalidDataException("Invalid CLI transport manifest", error));
        }
    }

    private static object Diagnostics(string component, Dispatcher serving, bool legacy)
    {
        // v1–v11 parse these fields as arrays of positive integers.
        object ListKeys(IEnumerable<string> keys) => legacy
            ? keys.Where(TransportManifest.IsLegacy).Select(key => int.Parse(key.AsSpan(1))).Order().ToArray()
            : keys.Order(StringComparer.Ordinal).ToArray();

        var selected = LoaderSelection.Read(component);
        var restart = selected.BuildId != typeof(Loader).Module.ModuleVersionId
            ? "required" : serving.Registration == "hot" ? "recommended" : "none";
        return new
        {
            registration = serving.Registration, restart,
            loader = new { active = Revision, installed = selected.Revision },
            installed = ListKeys(Installed(component)), loaded = ListKeys(serving.Loaded), disabled = ListKeys(serving.Disabled)
        };
    }
}
