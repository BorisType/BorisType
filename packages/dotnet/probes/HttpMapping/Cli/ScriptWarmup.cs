namespace BorisType.CliTransport;

// One instance per transport assembly. The loader shares the gate across generations
// because even first calls to different copies of the same library can interfere.
internal sealed class ScriptWarmup(SemaphoreSlim gate)
{
    private static readonly string[] Libraries =
    [
        "access.bs", "xquery.bs", "objects.bs", "read-form.bs", "object-types.bs",
        "object-data-types.bs", "custom-field-definitions.bs", "run-agent.bs", "package-operation.bs"
    ];
    private volatile bool ready;
    private volatile string? lastFailure;
    internal string State => ready ? "ready" : lastFailure != null ? "failed" : "cold";
    internal string? FailedLibrary => lastFailure;

    internal async ValueTask<Attempt?> EnterAsync(CancellationToken cancellation)
    {
        if (ready) return null;
        await gate.WaitAsync(cancellation);
        if (!ready) return new Attempt(this);
        gate.Release();
        return null;
    }

    // Acquire before creating a Datex scope. Release on denial or failure, or as
    // soon as all probes succeed, before invoking any user operation.
    internal sealed class Attempt(ScriptWarmup owner) : IDisposable
    {
        private bool disposed;

        internal string? Initialize(Func<string, string?> probe)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            foreach (string file in Libraries)
            {
                try
                {
                    if (probe(file) != file) return owner.lastFailure = file;
                }
                catch (Exception) { return owner.lastFailure = file; }
            }
            owner.lastFailure = null;
            owner.ready = true;
            Dispose();
            return null;
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            owner.Release();
        }
    }

    private void Release() => gate.Release();
}
