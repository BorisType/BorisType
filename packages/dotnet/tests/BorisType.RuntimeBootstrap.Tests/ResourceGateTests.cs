using System.Text.Json;
using BorisType.CliTransport;
using BorisType.CliLoader;
using Xunit;

namespace BorisType.RuntimeBootstrap.Tests;

public sealed class ResourceGateTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);

    [Fact]
    public async Task Only_conflicting_requests_wait_and_a_waiting_exclusive_request_cannot_be_overtaken()
    {
        var gate = new ResourceGate();
        using var first = await gate.EnterAsync(["1"], Token);
        var same = gate.EnterAsync(["1"], Token);
        Assert.False(same.IsCompleted);
        using var other = await gate.EnterAsync(["2"], Token).WaitAsync(Timeout, Token);
        var all = gate.EnterAsync(null, Token);
        var later = gate.EnterAsync(["3"], Token);
        Assert.False(all.IsCompleted);
        Assert.False(later.IsCompleted);
        first.Dispose();
        (await same.WaitAsync(Timeout, Token)).Dispose();
        Assert.False(all.IsCompleted);
        other.Dispose();
        using var exclusive = await all.WaitAsync(Timeout, Token);
        Assert.False(later.IsCompleted);
        exclusive.Dispose();
        (await later.WaitAsync(Timeout, Token)).Dispose();
    }

    [Fact]
    public async Task Move_reserves_both_paths_together_and_directory_uploads_cover_descendants()
    {
        var gate = new ResourceGate(paths: true);
        var root = Path.GetFullPath("tree");
        var a = Path.Combine(root, "a");
        var b = Path.Combine(root, "b");
        using var move = await gate.EnterAsync([a, b], Token);
        var reverse = gate.EnterAsync([b, a], Token);
        var target = gate.EnterAsync([b], Token);
        using var sibling = await gate.EnterAsync([b + "2"], Token).WaitAsync(Timeout, Token);
        var tree = gate.EnterAsync([root + Path.DirectorySeparatorChar], Token);
        var child = gate.EnterAsync([Path.Combine(root, "nested", "file")], Token);
        Assert.False(reverse.IsCompleted);
        Assert.False(target.IsCompleted);
        Assert.False(tree.IsCompleted);
        Assert.False(child.IsCompleted);
        move.Dispose();
        (await reverse.WaitAsync(Timeout, Token)).Dispose();
        (await target.WaitAsync(Timeout, Token)).Dispose();
        Assert.False(tree.IsCompleted);
        sibling.Dispose();
        using var directory = await tree.WaitAsync(Timeout, Token);
        Assert.False(child.IsCompleted);
        directory.Dispose();
        (await child.WaitAsync(Timeout, Token)).Dispose();
    }

    [Fact]
    public async Task Cancellation_removes_only_the_cancelled_reservation()
    {
        var gate = new ResourceGate();
        using var held = await gate.EnterAsync(["one"], Token);
        using var cancellation = new CancellationTokenSource();
        var pending = gate.EnterAsync(["one", "two"], cancellation.Token);
        var one = gate.EnterAsync(["one"], Token);
        var two = gate.EnterAsync(["two"], Token);
        Assert.False(two.IsCompleted);
        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
        (await two.WaitAsync(Timeout, Token)).Dispose();
        Assert.False(one.IsCompleted);
        held.Dispose();
        (await one.WaitAsync(Timeout, Token)).Dispose();
    }

    [Fact]
    public async Task A_slow_request_cannot_block_the_next_batch_of_independent_writes()
    {
        var gate = new ResourceGate();
        using var held = await gate.EnterAsync(["held"], Token);
        for (int i = 0; i < 100; i++)
        {
            var other = gate.EnterAsync(["other"], Token);
            Assert.True(other.IsCompletedSuccessfully, $"Blocked at independent operation {i + 1}");
            (await other).Dispose();
        }
    }

    [Fact]
    public async Task A_queue_on_one_document_does_not_fill_all_slots()
    {
        var gate = new ResourceGate();
        using var held = await gate.EnterAsync(["same"], Token);
        using var stop = new CancellationTokenSource();
        var waiting = Enumerable.Range(0, 64).Select(_ => gate.EnterAsync(["same"], stop.Token)).ToArray();
        var next = gate.EnterAsync(["different"], Token);
        bool ready = next.IsCompletedSuccessfully;
        stop.Cancel();
        foreach (var pending in waiting) await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
        (await next.WaitAsync(Timeout, Token)).Dispose();
        Assert.True(ready, "An unrelated ID waited for the backlog");
    }

    [Fact]
    public void Only_verified_single_document_operations_use_id_keys()
    {
        const string id = "18446744073709551615";
        foreach (string mode in new[] { "patch", "replace", "trash" })
        {
            var body = JsonSerializer.SerializeToElement(new { mode, id });
            Assert.Equal<string[]>([id], RequestKeys.Object(body));
            Assert.Equal<string[]>([id], RequestKeys.ById(body));
        }
        foreach (string mode in new[] { "create", "copy", "edit_page", "copy_page_type", "unknown" })
            Assert.Null(RequestKeys.Object(JsonSerializer.SerializeToElement(new { mode, id })));
        foreach (object invalid in new object[] { 1, "0", "01", "-1", "18446744073709551616", "1\0" })
            Assert.Null(RequestKeys.Object(JsonSerializer.SerializeToElement(new { mode = "patch", id = invalid })));
    }

    [Fact]
    public async Task Registry_readers_share_access_but_a_patch_excludes_them()
    {
        var gate = new ResourceGate();
        Task<IDisposable> Enter(string operation) =>
            gate.EnterAsync(RequestKeys.CustomFields(JsonSerializer.SerializeToElement(new { operation })), Token);
        using var list = await Enter("list");
        using var get = await Enter("get").WaitAsync(Timeout, Token);
        var patch = Enter("patch");
        var next = Enter("get");
        list.Dispose();
        Assert.False(patch.IsCompleted);
        get.Dispose();
        using var held = await patch.WaitAsync(Timeout, Token);
        Assert.False(next.IsCompleted);
        held.Dispose();
        (await next.WaitAsync(Timeout, Token)).Dispose();
    }

    [Fact]
    public async Task Package_status_can_read_a_published_receipt_while_import_holds_the_writer()
    {
        var gate = new ResourceGate();
        Task<IDisposable> Enter(string operation) =>
            gate.EnterAsync(RequestKeys.Package(JsonSerializer.SerializeToElement(new { operation })), Token);
        using var import = await Enter("import");
        var save = Enter("save");
        var status = Enter("status");
        Assert.False(save.IsCompleted);
        Assert.Equal(OperatingSystem.IsLinux(), status.IsCompletedSuccessfully);
        import.Dispose();
        (await save.WaitAsync(Timeout, Token)).Dispose();
        (await status.WaitAsync(Timeout, Token)).Dispose();
    }

    [Fact]
    public async Task Cancelling_a_move_cannot_let_a_later_writer_bypass_an_earlier_owner()
    {
        var gate = new ResourceGate();
        using var a = await gate.EnterAsync(["a"], Token);
        using var b = await gate.EnterAsync(["b"], Token);
        using var stop = new CancellationTokenSource();
        var move = gate.EnterAsync(["a", "b"], stop.Token);
        var writer = gate.EnterAsync(["a"], Token);
        stop.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => move);
        Assert.False(writer.IsCompleted);
        a.Dispose();
        (await writer.WaitAsync(Timeout, Token)).Dispose();
    }

    [Fact]
    public async Task Only_running_work_counts_toward_the_limit_and_cancelled_waiters_release_their_keys()
    {
        var gate = new ResourceGate();
        var active = new List<IDisposable>();
        for (int i = 0; i < 32; i++) active.Add(await gate.EnterAsync([i.ToString()], Token));
        using var stop = new CancellationTokenSource();
        var pending = gate.EnterAsync(["pending"], stop.Token);
        Assert.False(pending.IsCompleted);
        var later = gate.EnterAsync(["pending"], Token);
        stop.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
        Assert.False(later.IsCompleted);
        active[0].Dispose();
        (await later.WaitAsync(Timeout, Token)).Dispose();
        foreach (var lease in active) lease.Dispose();
        (await gate.EnterAsync(null, Token).WaitAsync(Timeout, Token)).Dispose();
    }

    [Fact]
    public async Task Full_queue_rejects_conflicts_but_preserves_independent_capacity_and_recovers_after_cancel()
    {
        var gate = new ResourceGate(waitLimit: 1);
        using var held = await gate.EnterAsync(["a"], Token);
        using var stop = new CancellationTokenSource();
        var waiting = gate.EnterAsync(["a"], stop.Token);
        await Assert.ThrowsAsync<QueueRejected>(() => gate.EnterAsync(["a"], Token));
        using var other = await gate.EnterAsync(["b"], Token);
        var snapshot = gate.Snapshot();
        Assert.Equal(2, snapshot.Active);
        Assert.Equal(1, snapshot.Waiting);
        Assert.Equal(1, snapshot.Rejected);
        stop.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting);
        Assert.Equal(0, gate.Snapshot().Waiting);
        Assert.Equal(1, gate.Snapshot().Cancelled);
        held.Dispose();
        using var retry = await gate.EnterAsync(["a"], Token);
    }

    [Fact]
    public async Task Timeout_releases_all_keys_before_a_later_request_is_admitted()
    {
        var gate = new ResourceGate(waitTimeoutMs: 50);
        using var held = await gate.EnterAsync(["a"], Token);
        var expiring = gate.EnterAsync(["a", "b"], Token);
        var error = await Assert.ThrowsAsync<QueueRejected>(() => expiring.WaitAsync(Timeout, Token));
        Assert.Equal("queue-timeout", error.Reason);
        Assert.Equal(1, gate.Snapshot().TimedOut);
        Assert.Equal(0, gate.Snapshot().Waiting);
        using var other = await gate.EnterAsync(["b"], Token);
        Assert.Equal(2, gate.Snapshot().Active);
    }

    [Fact]
    public async Task Large_publications_conflict_with_ancestors_and_children_but_not_siblings()
    {
        var gate = new ResourceGate(paths: true);
        var files = Enumerable.Range(0,10000).Select(i => $"deploy/sub/{i}").ToArray();
        using var held = await gate.EnterAsync(files, Token);
        using var other = await gate.EnterAsync(["deploy/sibling"], Token);
        var parent = gate.EnterAsync(["deploy/sub"], Token);
        var child = gate.EnterAsync(["deploy/sub/42/child"], Token);
        Assert.False(parent.IsCompleted);
        Assert.False(child.IsCompleted);
        held.Dispose();
        (await parent.WaitAsync(Timeout, Token)).Dispose();
        (await child.WaitAsync(Timeout, Token)).Dispose();
    }
}
