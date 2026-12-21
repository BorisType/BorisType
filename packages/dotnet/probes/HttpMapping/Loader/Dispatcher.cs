using System.Diagnostics;
using System.Collections.Concurrent;
using Microsoft.AspNetCore.Http;
using Reserve = System.Func<string, string[]?, Microsoft.AspNetCore.Http.HttpContext, System.Threading.Tasks.Task<System.IDisposable?>>;
using Handler = System.Func<Microsoft.AspNetCore.Http.HttpContext, Microsoft.AspNetCore.Http.RequestDelegate, System.Threading.Tasks.Task>;

namespace BorisType.CliLoader;

// Generation handlers are immutable for the lifetime of the process.
internal sealed class Dispatcher
{
    internal string Registration { get; init; } = "startup";
    private readonly ConcurrentDictionary<string, byte> disabled = new();
    internal string[] Disabled => disabled.Keys.ToArray();
    internal void Disable(string generation) => disabled.TryAdd(generation, 0);
    private sealed record Entry(Guid BuildId, Lazy<Handler?> Handler)
    {
        internal DateTimeOffset? LastUsed;
        internal int Active;
        internal volatile bool Failed;
    }
    private const int RequestLimit = 256;
    private const long ByteLimit = 256L * 1024 * 1024;
    private readonly object counters = new();
    private readonly long started = Stopwatch.GetTimestamp();
    private int active, monitoring;
    private long bytes, completed, rejected, errors, elapsedMs, maxMs;
    internal object Metrics()
    {
        lock (counters)
            return new { active, completed, httpErrors = errors, rejected, activeBodyBytes = bytes,
                requestLimit = RequestLimit, byteLimit = ByteLimit, maxMs,
                averageMs = completed == 0 ? 0 : elapsedMs / completed };
    }

    internal bool CanPrune(string key) => disabled.ContainsKey(key) && !entries.ContainsKey(key);
    internal void ForgetDisabled(string key) => disabled.TryRemove(key, out _);

    internal object Diagnostics(string component, IEnumerable<string> installed)
    {
        var generations = installed.Order(StringComparer.Ordinal).Select(key =>
        {
            entries.TryGetValue(key, out var entry);
            bool marked = File.Exists(Path.Combine(component, "transports", key, "disabled"));
            bool off = disabled.ContainsKey(key);
            var handler = entry?.Handler;
            string state = off ? "disabled" : handler == null ? "pending" : entry!.Failed ? "failed" : !handler.IsValueCreated ? "idle"
                : handler.Value == null ? "incompatible" : "loaded";
            lock (counters)
                return new { generation = key, state, marked, lastUsed = entry?.LastUsed, active = entry?.Active ?? 0,
                    canPrune = marked && CanPrune(key) };
        }).ToArray();
        return new {
            uptimeMs = (long)Stopwatch.GetElapsedTime(started).TotalMilliseconds,
            registration = Registration, generations, requests = Metrics(), queues = resources.Snapshot(),
            uploads = new { active = ResourceGates.UploadLimit - resources.Uploads.CurrentCount, limit = ResourceGates.UploadLimit }
        };
    }
    private readonly ConcurrentDictionary<string, Entry> entries = new();
    private readonly ResourceGates resources = new();

    // Cross-assembly contract uses only framework types. Previous handlers
    // cannot participate in these reservations and must never dispatch.
    internal Handler? Bind(Type mapping, Func<string, string, bool, object> diagnostics)
    {
        var factory = mapping.GetMethod("CreateHandlerV4");
        if (factory == null) return null;
        var create = factory.CreateDelegate<Func<Reserve, SemaphoreSlim, SemaphoreSlim, Func<string, string, bool, object>, Handler>>();
        return create(resources.ReserveAsync, resources.Warmup, resources.Uploads, diagnostics);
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
        string key = "", route = "";
        if (context.Request.Path.StartsWithSegments("/api/boristype", out var suffix))
        {
            bool build = suffix.StartsWithSegments("/builds", StringComparison.Ordinal, out var rest);
            var path = (build ? rest : suffix).Value ?? "";
            int end = path.Length > 1 ? path.IndexOf('/', 1) : -1;
            key = end > 1 ? path[1..end] : "";
            if (end > 1) route = path[end..];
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
            entry.Failed = true;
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
        bool monitor = route is "/diagnostics" or "/status";
        long size = context.Request.ContentLength ?? 0;
        lock (counters)
        {
            if (monitor ? monitoring >= 8 : active >= RequestLimit || size > ByteLimit - bytes)
            {
                rejected++;
                ResourceGates.Reject(context.Response, "request-limit");
                return Task.CompletedTask;
            }
            if (monitor) monitoring++;
            else { active++; bytes += size; entry.Active++; }
        }
        return Run(entry, selected, context, next, monitor, size);
    }

    private async Task Run(Entry entry, Handler handler, HttpContext context, RequestDelegate next, bool monitor, long size)
    {
        long begin = Stopwatch.GetTimestamp();
        bool returned = false;
        try
        {
            await handler(context, next);
            returned = true;
        }
        finally
        {
            long ms = (long)Stopwatch.GetElapsedTime(begin).TotalMilliseconds;
            lock (counters)
            {
                if (monitor) monitoring--;
                else
                {
                    active--;
                    entry.Active--;
                    bytes -= size;
                    completed++;
                    elapsedMs += ms;
                    maxMs = Math.Max(maxMs, ms);
                    if (!returned || context.Response.StatusCode >= 400) errors++;
                    else if (!context.RequestAborted.IsCancellationRequested) entry.LastUsed = DateTimeOffset.UtcNow;
                }
            }
        }
    }
}
