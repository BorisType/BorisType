using System.Collections.Concurrent;
using System.Globalization;
using Microsoft.AspNetCore.Http;
using Handler = System.Func<Microsoft.AspNetCore.Http.HttpContext, Microsoft.AspNetCore.Http.RequestDelegate, System.Threading.Tasks.Task>;

namespace BorisType.CliLoader;

// A generation is immutable for the lifetime of the process. Only resource gates span generations.
internal sealed class Dispatcher
{
    internal string Registration { get; init; } = "startup";
    private readonly ConcurrentDictionary<int, byte> disabled = new();
    internal int[] Disabled => disabled.Keys.Order().ToArray();
    internal void Disable(int generation) => disabled.TryAdd(generation, 0);
    private sealed record Entry(Guid BuildId, Lazy<Handler> Handler);
    private readonly ConcurrentDictionary<int, Entry> entries = new();
    private readonly ConcurrentDictionary<string, SemaphoreSlim> gates = new();
    internal SemaphoreSlim Gate(string name, int count) => gates.GetOrAdd(name, _ => new(count, count));

    internal void Add(int version, Guid buildId, Func<Handler> load)
    {
        // Removing the marker on disk only takes effect at the next startup.
        if (disabled.ContainsKey(version)) throw new InvalidOperationException("Disabled generation requires restart");
        if (entries.GetOrAdd(version, _ => new Entry(buildId, new(load))).BuildId != buildId)
            throw new InvalidDataException("Transport generation already registered with another build");
    }

    internal int[] Loaded => entries.Where(pair => pair.Value.Handler.IsValueCreated).Select(pair => pair.Key).Order().ToArray();

    internal Task Dispatch(HttpContext context, RequestDelegate next)
    {
        var request = context.Request;
        string? key;
        if (request.Path.StartsWithSegments("/api/boristype", out var suffix))
        {
            string path = suffix.Value ?? "";
            int end = path.Length > 1 ? path.IndexOf('/', 1) : -1;
            key = end > 2 && path.StartsWith("/v", StringComparison.Ordinal) ? path[2..end] : null;
        }
        else
        {
            // Pre-loader JSON RPC clients have no generation header. Ordinary SOAP never reaches this dispatcher.
            key = request.Headers.TryGetValue("X-BorisType-Generation", out var value) ? value.ToString() : "1";
        }
        if (!int.TryParse(key, NumberStyles.None, CultureInfo.InvariantCulture, out var version) ||
            version < 1 || key != version.ToString(CultureInfo.InvariantCulture) || !entries.TryGetValue(version, out var entry))
        {
            context.Response.StatusCode = disabled.ContainsKey(version) ? 410 : 404;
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
        return selected(context, next);
    }
}
