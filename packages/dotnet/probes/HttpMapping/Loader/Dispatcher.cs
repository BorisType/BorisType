using Microsoft.AspNetCore.Http;

namespace BorisType.CliLoader;

internal sealed record Release(Version Version, Guid BuildId, Func<HttpContext, RequestDelegate, Task> Handle, Func<bool> TryRetire);

// Each release owns its write gates and upload spools. Never run two releases concurrently.
internal sealed class Dispatcher(Release initial)
{
    private readonly object gate = new();
    private Release current = initial;
    private int requests;

    internal string Replace(Release candidate)
    {
        lock (gate)
        {
            if (candidate.Version < current.Version) return "restart_required";
            if (candidate.Version == current.Version)
                return candidate.BuildId == current.BuildId ? "active" : "restart_required";
            if (requests != 0 || !current.TryRetire()) return "busy";
            current = candidate;
            return "active";
        }
    }

    internal async Task Dispatch(HttpContext context, RequestDelegate next)
    {
        Release selected;
        lock (gate)
        {
            selected = current;
            requests++;
        }
        try { await selected.Handle(context, next); }
        finally { lock (gate) requests--; }
    }
}
