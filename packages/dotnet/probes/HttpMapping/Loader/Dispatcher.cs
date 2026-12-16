using System.Collections.Concurrent;
using Microsoft.AspNetCore.Http;
using Handler = System.Func<Microsoft.AspNetCore.Http.HttpContext, Microsoft.AspNetCore.Http.RequestDelegate, System.Threading.Tasks.Task>;

namespace BorisType.CliLoader;

// A generation is immutable for the lifetime of the process. Only resource gates span generations.
internal sealed class Dispatcher
{
    internal string Registration { get; init; } = "startup";
    private readonly ConcurrentDictionary<string, byte> disabled = new();
    internal string[] Disabled => disabled.Keys.ToArray();
    internal void Disable(string generation) => disabled.TryAdd(generation, 0);
    private sealed record Entry(Guid BuildId, Lazy<Handler> Handler)
    {
        internal volatile bool QueryReady;
    }
    private readonly SemaphoreSlim firstQuery = new(1, 1);
    private readonly ConcurrentDictionary<string, Entry> entries = new();
    private readonly ConcurrentDictionary<string, SemaphoreSlim> gates = new();
    internal SemaphoreSlim Gate(string name, int count) => gates.GetOrAdd(name, _ => new(count, count));

    internal void Add(string version, Guid buildId, Func<Handler> load)
    {
        // Removing the marker on disk only takes effect at the next startup.
        if (disabled.ContainsKey(version)) throw new InvalidOperationException("Disabled generation requires restart");
        if (entries.GetOrAdd(version, _ => new Entry(buildId, new(load))).BuildId != buildId)
            throw new InvalidDataException("Transport generation already registered with another build");
    }

    internal string[] Loaded => entries.Where(pair => pair.Value.Handler.IsValueCreated).Select(pair => pair.Key).ToArray();

    internal Task Dispatch(HttpContext context, RequestDelegate next)
    {
        var request = context.Request;
        string key;
        bool query = false;
        if (request.Path.StartsWithSegments("/api/boristype", out var suffix))
        {
            bool build = suffix.StartsWithSegments("/builds", StringComparison.Ordinal, out var rest);
            var path = (build ? rest : suffix).Value ?? "";
            int end = path.Length > 1 ? path.IndexOf('/', 1) : -1;
            key = end > 1 ? path[1..end] : "";
            query = end > 1 && path.AsSpan(end).SequenceEqual("/xquery") && HttpMethods.IsPost(request.Method);
            if (!(build ? TransportManifest.IsId(key) : TransportManifest.IsLegacy(key))) key = "";
        }
        else
        {
            // Old RPC clients send a number, or omit the header for v1. Never fall back on a bad header.
            var value = request.Headers.TryGetValue("X-BorisType-Generation", out var header) ? header.ToString() : "1";
            key = TransportManifest.IsId(value) ? value : "v" + value;
        }
        if (!entries.TryGetValue(key, out var entry))
        {
            context.Response.StatusCode = disabled.ContainsKey(key) ? 410 : 404;
            return Task.CompletedTask;
        }
        Handler selected;
        try { selected = entry.Handler.Value; }
        catch (Exception)
        {
            // A broken generation is not an invitation to reinstall or dispatch to another generation.
            context.Response.StatusCode = 503;
            return Task.CompletedTask;
        }
        return query && !entry.QueryReady ? FirstQuery(entry, selected, context, next) : selected(context, next);
    }

    // HCM 2025.2 can cache a missing BtQueryJson when xquery.bs is first loaded concurrently.
    // Protect the first successful call across old and new handlers. Never replay an operation.
    private async Task FirstQuery(Entry entry, Handler selected, HttpContext context, RequestDelegate next)
    {
        await firstQuery.WaitAsync(context.RequestAborted);
        if (entry.QueryReady)
        {
            firstQuery.Release();
            await selected(context, next);
            return;
        }
        try
        {
            await selected(context, next);
            entry.QueryReady = context.Response.StatusCode == StatusCodes.Status200OK;
        }
        finally { firstQuery.Release(); }
    }
}
