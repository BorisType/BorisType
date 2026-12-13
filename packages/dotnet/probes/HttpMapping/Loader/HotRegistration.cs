using System.Collections;
using System.Reflection;
using Datex.XHTTP;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Primitives;

namespace BorisType.CliLoader;

// First installation only. The public DI EndpointDataSource is not the one used by the live matcher.
// Keep this optional, version-specific workaround out of both startup and subsequent release switches.
internal sealed class HotRegistration(RequestDelegate handler, RequestDelegate rpc) : EndpointDataSource
{
    private const BindingFlags Instance = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;

    public override IReadOnlyList<Endpoint> Endpoints { get; } =
        [new RouteEndpoint(handler, RoutePatternFactory.Parse("/api/boristype/{**route}"), 0,
            EndpointMetadataCollection.Empty, "BorisType CLI"),
         new RouteEndpoint(rpc, RoutePatternFactory.Parse("/api/spxml/{method}", defaults: null,
             parameterPolicies: new { method = new CliCall() }), 0, EndpointMetadataCollection.Empty, "BorisType RPC")];

    // A plain MapPost would also capture native SOAP and unrelated HCM clients.
    private sealed class CliCall : IRouteConstraint
    {
        public bool Match(HttpContext? context, IRouter? route, string key, RouteValueDictionary values, RouteDirection direction)
            => direction == RouteDirection.IncomingRequest && context != null && Loader.IsRpc(context.Request);
    }

    // A late endpoint has no middleware 'next'. Continue the admitted, translated request in
    // the same native HCM handler that Startup.Run uses on this build. No loopback HTTP.
    internal static async Task NativeCall(HttpContext context)
    {
        if (!HttpMethods.IsPost(context.Request.Method) || context.Request.Path != "/api/spxml/CallMethod" ||
            context.Request.ContentType != "application/soap+xml; charset=UTF-8")
            throw new InvalidOperationException("Expected a translated RPC request");
        Context.BeginHttpRequest();
        try
        {
            Thread.CurrentPrincipal = null;
            await Context.ProcessHttpRequestAsync();
        }
        finally { Context.EndHttpRequest(); }
    }

    public override IChangeToken GetChangeToken() => new CancellationChangeToken(CancellationToken.None);

    internal static void Install(RequestDelegate handler, RequestDelegate rpc)
    {
        if (!OperatingSystem.IsLinux() ||
            typeof(Middleware).Module.ModuleVersionId.ToString("D") != "a43ed2b2-82ae-4951-9ef4-b8b3bd5196b4" ||
            typeof(CompositeEndpointDataSource).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
                != "9.0.11+d3aba8fe1a0d0f5c145506f292b72ea9d28406fc")
            throw new NotSupportedException("Unverified HCM or ASP.NET Core routing build");

        var scope = Middleware.Host.Services.GetRequiredService<IServiceScopeFactory>();
        object lifetime;
        lock (Property(scope, "Sync"))
        {
            var owned = (IEnumerable)Property(scope, "Disposables");
            lifetime = owned.Cast<object>().Single(item => item.GetType().FullName ==
                "Microsoft.AspNetCore.Routing.Matching.DataSourceDependentMatcher+Lifetime");
        }
        var live = (CompositeEndpointDataSource)Field(Property(lifetime, "Cache"), "_dataSource");
        var rebuild = live.GetType().GetMethod("HandleChange", Instance, [typeof(bool)])!
            .CreateDelegate<Action<bool>>(live);
        var source = new HotRegistration(handler, rpc);
        lock (Field(live, "_lock"))
        {
            var sources = (ICollection<EndpointDataSource>)live.DataSources;
            if (live.Endpoints.OfType<RouteEndpoint>().Any(e =>
                e.RoutePattern.RawText?.TrimStart('/') is string path &&
                (path.StartsWith("api/boristype/", StringComparison.OrdinalIgnoreCase) ||
                 path.StartsWith("api/spxml/", StringComparison.OrdinalIgnoreCase))))
                throw new InvalidOperationException("BorisType route already registered");
            sources.Add(source);
            try { rebuild(true); }
            catch
            {
                sources.Remove(source);
                rebuild(true);
                throw;
            }
        }
    }

    private static object Property(object obj, string name) =>
        obj.GetType().GetProperty(name, Instance)?.GetValue(obj) ?? throw new MissingMemberException(name);
    private static object Field(object obj, string name) =>
        obj.GetType().GetField(name, Instance)?.GetValue(obj) ?? throw new MissingFieldException(name);
}
