using System.Diagnostics;
using Microsoft.AspNetCore.Http;

namespace BorisType.CliLoader;

internal sealed class ResourceGates
{
    internal readonly SemaphoreSlim Warmup = new(1, 1);
    internal const int UploadLimit = 16;
    internal readonly SemaphoreSlim Uploads = new(UploadLimit, UploadLimit);
    private readonly Dictionary<string, ResourceGate> gates = new(StringComparer.Ordinal)
    {
        ["files"] = new(paths: true),
        ["objects"] = new(),
        ["cache"] = new(),
        ["packages"] = new(),
        ["custom-fields"] = new()
    };

    internal Dictionary<string, QueueSnapshot> Snapshot() => gates.ToDictionary(pair => pair.Key, pair => pair.Value.Snapshot());

    internal async Task<IDisposable?> ReserveAsync(string family, string[]? keys, HttpContext context)
    {
        try { return await gates[family].EnterAsync(keys, context.RequestAborted); }
        catch (QueueRejected e)
        {
            Reject(context.Response, e.Reason);
            return null;
        }
    }

    internal static void Reject(HttpResponse response, string reason)
    {
        response.StatusCode = StatusCodes.Status429TooManyRequests;
        response.Headers.CacheControl = "no-store";
        response.Headers["X-BorisType-Error"] = reason;
        response.Headers["X-BorisType-Dispatch"] = "not-attempted";
    }
}

internal sealed class QueueRejected(string reason) : Exception(reason)
{
    internal string Reason => Message;
}

internal sealed record QueueSnapshot(int Active, int Waiting, int ActiveLimit, int WaitLimit, int WaitTimeoutMs,
    long LongestWaitMs, long Completed, long Rejected, long TimedOut, long Cancelled);

internal sealed class ResourceGate(bool paths = false, int waitLimit = 128, int waitTimeoutMs = 5000)
{
    private const int ActiveLimit = 32;
    private readonly LinkedList<Reservation> reservations = new();
    private readonly SemaphoreSlim running = new(ActiveLimit, ActiveLimit);
    private int waiting;
    private long completed, rejected, timedOut, cancelled;

    internal QueueSnapshot Snapshot()
    {
        lock (reservations)
        {
            var oldest = reservations.FirstOrDefault(r => !r.Running);
            return new(reservations.Count - waiting, waiting, ActiveLimit, waitLimit, waitTimeoutMs,
                oldest == null ? 0 : (long)Stopwatch.GetElapsedTime(oldest.Start).TotalMilliseconds,
                completed, rejected, timedOut, cancelled);
        }
    }

    // null reserves the whole family, [] is compatible with every non-exclusive operation.
    internal async Task<IDisposable> EnterAsync(string[]? keys, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        if (paths && keys != null)
        {
            // The trailing separator makes ancestry a prefix test, even for a root.
            // Sorting once avoids a quadratic comparison of two large push manifests.
            keys = Array.ConvertAll(keys, path => {
                var full = Path.GetFullPath(path);
                return Path.EndsInDirectorySeparator(full) ? full : full + Path.DirectorySeparatorChar;
            });
            Array.Sort(keys, PathOrder);
        }
        var current = new Reservation(this, keys);
        Task? blocker;
        lock (reservations)
        {
            cancellation.ThrowIfCancellationRequested();
            blocker = PreviousConflict(reservations.Last, keys);
            if (blocker == null && running.Wait(0))
            {
                current.Running = true;
                reservations.AddLast(current.Node);
                return current;
            }
            if (waiting >= waitLimit)
            {
                rejected++;
                throw new QueueRejected("queue-full");
            }
            reservations.AddLast(current.Node);
            waiting++;
        }
        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            deadline.CancelAfter(waitTimeoutMs);
            // After a queued move (A,B) is cancelled, still wait for earlier owners.
            while (blocker != null)
            {
                await blocker.WaitAsync(deadline.Token);
                lock (reservations) blocker = PreviousConflict(current.Node.Previous, keys);
            }
            await running.WaitAsync(deadline.Token);
            lock (reservations)
            {
                waiting--;
                current.Running = true;
            }
            return current;
        }
        catch (OperationCanceledException)
        {
            bool aborted = cancellation.IsCancellationRequested;
            lock (reservations) { if (aborted) cancelled++; else timedOut++; }
            current.Dispose();
            if (aborted) throw;
            throw new QueueRejected("queue-timeout");
        }
        catch { current.Dispose(); throw; }
    }

    private Task? PreviousConflict(LinkedListNode<Reservation>? node, string[]? keys)
    {
        for (; node != null; node = node.Previous)
            if (Conflicts(node.Value.Keys, keys)) return node.Value.Done.Task;
        return null;
    }

    private static readonly StringComparer PathOrder = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    private bool Conflicts(string[]? a, string[]? b)
    {
        if (a == null || b == null) return true;
        if (!paths) return a.Any(x => Array.IndexOf(b, x) >= 0);
        var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        for (int i = 0, j = 0; i < a.Length && j < b.Length;)
        {
            if (a[i].StartsWith(b[j], comparison) || b[j].StartsWith(a[i], comparison)) return true;
            if (PathOrder.Compare(a[i], b[j]) < 0) i++;
            else j++;
        }
        return false;
    }

    private sealed class Reservation : IDisposable
    {
        private readonly ResourceGate owner;
        internal readonly long Start = Stopwatch.GetTimestamp();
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
                if (Running)
                {
                    owner.completed++;
                    owner.running.Release();
                }
                else owner.waiting--;
            }
            Done.SetResult();
        }
    }
}
