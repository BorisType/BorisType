namespace BorisType.CliLoader;

// One instance per dispatcher. The transport provides the keys, the loader
// owns all waiting and running reservations across the installed generations.
internal sealed class ResourceGates
{
    internal readonly SemaphoreSlim Warmup = new(1, 1);
    internal readonly SemaphoreSlim Uploads = new(16, 16);
    private readonly Dictionary<string, ResourceGate> gates = new(StringComparer.Ordinal)
    {
        ["files"] = new(paths: true),
        ["objects"] = new(),
        ["cache"] = new(),
        ["packages"] = new(),
        ["custom-fields"] = new()
    };

    internal Task<IDisposable> EnterAsync(string family, string[]? keys, CancellationToken cancellation) =>
        gates[family].EnterAsync(keys, cancellation);
}

internal sealed class ResourceGate(bool paths = false)
{
    private readonly LinkedList<Reservation> reservations = new();
    private readonly SemaphoreSlim running = new(32, 32);

    // null reserves the entire family. Reserve all keys together so a move
    // cannot hold one path while waiting to acquire its other path.
    internal async Task<IDisposable> EnterAsync(string[]? keys, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        if (paths && keys != null)
            keys = Array.ConvertAll(keys, path => Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)));

        var current = new Reservation(this, keys);
        lock (reservations) reservations.AddLast(current.Node);
        try
        {
            // Recheck after each wake-up. If a queued move (A,B) is cancelled,
            // the next B must still wait for any earlier owner of B.
            while (PreviousConflict(current) is { } blocker) await blocker.WaitAsync(cancellation);
            // Only runnable work consumes capacity. Waiters for a busy ID
            // cannot fill the worker slots or impose a batch boundary.
            await running.WaitAsync(cancellation);
            current.Running = true;
            return current;
        }
        catch { current.Dispose(); throw; }
    }

    private Task? PreviousConflict(Reservation current)
    {
        lock (reservations)
        {
            for (var node = current.Node.Previous; node != null; node = node.Previous)
                if (Conflicts(node.Value.Keys, current.Keys)) return node.Value.Done.Task;
            return null;
        }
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

    private sealed class Reservation : IDisposable
    {
        private readonly ResourceGate owner;
        internal readonly LinkedListNode<Reservation> Node;
        internal readonly string[]? Keys;
        internal readonly TaskCompletionSource Done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal bool Running;

        internal Reservation(ResourceGate owner, string[]? keys)
        {
            this.owner = owner;
            Keys = keys;
            Node = new(this);
        }

        public void Dispose()
        {
            lock (owner.reservations)
            {
                if (Node.List == null) return;
                owner.reservations.Remove(Node);
            }
            if (Running) owner.running.Release();
            Done.SetResult();
        }
    }
}
