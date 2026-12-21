using System.Collections.Concurrent;
using Microsoft.AspNetCore.Http;
using Reserve = System.Func<string, string[]?, System.Threading.CancellationToken, System.Threading.Tasks.Task<System.IDisposable>>;
using Handler = System.Func<Microsoft.AspNetCore.Http.HttpContext, Microsoft.AspNetCore.Http.RequestDelegate, System.Threading.Tasks.Task>;

namespace BorisType.CliLoader;

// A generation is immutable for the lifetime of the process. Only resource gates span generations.
internal sealed class Dispatcher
{
    internal string Registration { get; init; } = "startup";
    private readonly ConcurrentDictionary<string, byte> disabled = new();
    internal string[] Disabled => disabled.Keys.ToArray();
    internal void Disable(string generation) => disabled.TryAdd(generation, 0);
    private sealed record Entry(Guid BuildId, Lazy<Handler?> Handler);
    private readonly ConcurrentDictionary<string, Entry> entries = new();
    private readonly ResourceGates resources = new();

    // Cross-assembly contract uses only framework types. Previous handlers
    // cannot participate in these reservations and must never dispatch.
    internal Handler? Bind(Type mapping, Func<object> diagnostics)
    {
        var factory = mapping.GetMethod("CreateHandlerV3");
        if (factory == null) return null;
        var create = factory.CreateDelegate<Func<Reserve, SemaphoreSlim, SemaphoreSlim, Func<object>, Handler>>();
        return create(resources.EnterAsync, resources.Warmup, resources.Uploads, diagnostics);
    }

    internal void Add(string version, Guid buildId, Func<Handler?> load)
    {
        // Removing the marker on disk only takes effect at the next startup.
        if (disabled.ContainsKey(version)) throw new InvalidOperationException("Disabled generation requires restart");
        if (entries.GetOrAdd(version, _ => new Entry(buildId, new(load))).BuildId != buildId)
            throw new InvalidDataException("Transport generation already registered with another build");
    }

    // Explicit installation must not acknowledge an old handler as active.
    // Startup discovery still leaves every generation lazy.
    internal string Activate(string key) =>
        entries[key].Handler.Value == null ? "incompatible-transport" : "active";

    internal string[] Loaded => entries.Where(pair => pair.Value.Handler.IsValueCreated && pair.Value.Handler.Value != null).Select(pair => pair.Key).ToArray();

    internal Task Dispatch(HttpContext context, RequestDelegate next)
    {
        string key = "";
        if (context.Request.Path.StartsWithSegments("/api/boristype", out var suffix))
        {
            bool build = suffix.StartsWithSegments("/builds", StringComparison.Ordinal, out var rest);
            var path = (build ? rest : suffix).Value ?? "";
            int end = path.Length > 1 ? path.IndexOf('/', 1) : -1;
            key = end > 1 ? path[1..end] : "";
            if (!(build ? TransportManifest.IsId(key) : TransportManifest.IsLegacy(key))) key = "";
        }
        if (!entries.TryGetValue(key, out var entry))
        {
            context.Response.StatusCode = disabled.ContainsKey(key) ? 410 : 404;
            return Task.CompletedTask;
        }
        Handler? selected;
        try { selected = entry.Handler.Value; }
        catch (Exception)
        {
            // A broken generation is not an invitation to reinstall or dispatch to another generation.
            context.Response.StatusCode = 503;
            return Task.CompletedTask;
        }
        if (selected == null)
        {
            context.Response.StatusCode = StatusCodes.Status409Conflict;
            context.Response.Headers["X-BorisType-Dispatch"] = "not-attempted";
            context.Response.Headers["X-BorisType-Error"] = "incompatible-transport";
            return Task.CompletedTask;
        }
        return selected(context, next);
    }
}
