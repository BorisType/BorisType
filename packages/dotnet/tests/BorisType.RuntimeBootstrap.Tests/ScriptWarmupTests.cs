using BorisType.CliTransport;
using Xunit;

namespace BorisType.RuntimeBootstrap.Tests;

public sealed class ScriptWarmupTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Simultaneous_callers_wait_for_one_complete_pass_before_dispatch()
    {
        using var gate = new SemaphoreSlim(1, 1);
        var generation = new ScriptWarmup(gate);
        using var first = await generation.EnterAsync(Token);
        Assert.NotNull(first);
        var waiting = Enumerable.Range(0, 8).Select(_ => generation.EnterAsync(Token).AsTask()).ToArray();
        var seen = new List<string>();
        Assert.Null(first.Initialize(file =>
        {
            Assert.All(waiting, pending => Assert.False(pending.IsCompleted));
            seen.Add(file);
            return file;
        }));
        var shipped = Path.Combine(AppContext.BaseDirectory, "kestrel", "release", "spxml");
        Assert.Equal(Directory.GetFiles(shipped, "*.bs").Select(Path.GetFileName).Order(), seen.Order());
        // The first request can still be executing user code here.
        Assert.All(await Task.WhenAll(waiting).WaitAsync(TimeSpan.FromSeconds(5), Token), Assert.Null);
        Assert.Equal(1, gate.CurrentCount);
    }

    [Fact]
    public async Task Generations_share_the_cold_gate_but_ready_requests_do_not_wait()
    {
        using var gate = new SemaphoreSlim(1, 1);
        var a = new ScriptWarmup(gate);
        var b = new ScriptWarmup(gate);
        using var first = await a.EnterAsync(Token);
        var other = b.EnterAsync(Token);
        Assert.False(other.IsCompleted);
        Assert.Null(first!.Initialize(name => name));
        using var second = await other;
        Assert.NotNull(second);
        var warm = a.EnterAsync(Token);
        Assert.True(warm.IsCompletedSuccessfully);
        Assert.Null(await warm);
        Assert.Null(second.Initialize(name => name));
        Assert.Equal(1, gate.CurrentCount);
    }

    [Fact]
    public async Task Denial_cancellation_and_a_failed_probe_never_publish_readiness()
    {
        using var gate = new SemaphoreSlim(1, 1);
        var generation = new ScriptWarmup(gate);
        using (var denied = await generation.EnterAsync(Token))
        {
            Assert.NotNull(denied);
            using var cancelled = new CancellationTokenSource();
            var waiter = generation.EnterAsync(cancelled.Token);
            cancelled.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiter.AsTask());
        }
        using (var failed = await generation.EnterAsync(Token))
            Assert.Equal("xquery.bs", failed!.Initialize(name => name == "xquery.bs" ? "other.bs" : name));
        using (var failed = await generation.EnterAsync(Token))
            Assert.Equal("objects.bs", failed!.Initialize(name => name == "objects.bs" ? throw new IOException() : name));
        using var next = await generation.EnterAsync(Token);
        Assert.NotNull(next);
        Assert.Null(next.Initialize(name => name));
        Assert.Null(await generation.EnterAsync(Token));
    }
}
