namespace BorisType.CliTransport;

// Keep the loader v2 semaphore for the whole group. A different generation
// (including one that knows nothing about keys) still gets exclusive access.
internal sealed class ResourceGate(SemaphoreSlim shared, bool paths = false)
{
    internal const int BatchSize = 32;
    private readonly SemaphoreSlim slots = new(BatchSize, BatchSize);
    private readonly SemaphoreSlim admission = new(1, 1);
    private readonly List<Reservation> reservations = [];
    private int users, admitted;

    // null reserves the entire family. Reserve every key in a single step so
    // opposite moves cannot deadlock and later work cannot overtake a conflict.
    internal async Task<IDisposable> EnterAsync(string[]? keys, CancellationToken cancellation)
    {
        if (paths && keys != null)
            keys = Array.ConvertAll(keys, path => Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)));
        await slots.WaitAsync(cancellation);
        var current = new Reservation(this, keys);
        try
        {
            Task[] blockers;
            lock (reservations)
            {
                blockers = reservations.Where(r => Conflicts(r.Keys, keys)).Select(r => r.Done.Task).ToArray();
                reservations.Add(current);
            }
            foreach (var blocker in blockers) await blocker.WaitAsync(cancellation);
            await admission.WaitAsync(cancellation);
            try
            {
                lock (reservations)
                {
                    if (users > 0 && admitted < BatchSize)
                    {
                        users++;
                        admitted++;
                        current.Joined = true;
                        return current;
                    }
                }

                // Close a full batch even under continuous load. Hold no monitor
                // here: the last user must be able to return the shared permit.
                await shared.WaitAsync(cancellation);
                lock (reservations)
                {
                    users = admitted = 1;
                    current.Joined = true;
                }
                return current;
            }
            finally { admission.Release(); }
        }
        catch { current.Dispose(); throw; }
    }

    private bool Conflicts(string[]? a, string[]? b)
    {
        if (a == null || b == null) return true;
        foreach (var x in a)
            foreach (var y in b)
                if (paths ? Contains(x, y) || Contains(y, x) : x == y) return true;
        return false;
    }

    private static bool Contains(string parent, string child)
    {
        var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        return child.StartsWith(parent, comparison) && (child.Length == parent.Length ||
            Path.EndsInDirectorySeparator(parent) || child[parent.Length] == Path.DirectorySeparatorChar);
    }

    private sealed class Reservation(ResourceGate owner, string[]? keys) : IDisposable
    {
        internal readonly string[]? Keys = keys;
        internal readonly TaskCompletionSource Done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal bool Joined;

        public void Dispose()
        {
            lock (owner.reservations)
            {
                if (!owner.reservations.Remove(this)) return;
                if (Joined && --owner.users == 0) owner.ReleaseShared();
            }
            Done.SetResult();
            owner.slots.Release();
        }
    }

    private void ReleaseShared() => shared.Release();
}
