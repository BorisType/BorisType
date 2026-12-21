using Datex.XHTTP;
using logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Websoft.Commons;

namespace BorisType.CliTransport;

public sealed partial class Mapping : IDatexHttpMapping
{
    private static readonly BorisType.CliLoader.ResourceGates Resources = new();

    public static bool Register() => Middleware.RegisterAspNetMapping(typeof(Mapping).Assembly.FullName!, typeof(Mapping).FullName!);

    public static bool RegisterCompiled(string expectedBuildId) =>
        Guid.TryParse(expectedBuildId, out var expected) && expected == typeof(Mapping).Module.ModuleVersionId && Register();

    public (bool, Exception?) Initialize(IApplicationBuilder app, IEndpointRouteBuilder endpoints, Dictionary<string, object> settings, clog log)
    {
        var handler = CreateHandlerV4(Resources.ReserveAsync, Resources.Warmup, Resources.Uploads, null);
        app.Use((HttpContext context, RequestDelegate next) => handler(context, next));
        return (true, null);
    }
}
