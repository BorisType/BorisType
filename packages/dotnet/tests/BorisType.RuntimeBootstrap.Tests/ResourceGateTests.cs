using System.Text.Json;
using BorisType.CliTransport;
using Xunit;

namespace BorisType.RuntimeBootstrap.Tests;

public sealed class ResourceGateTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);

    [Fact]
    public async Task Only_conflicting_requests_wait_and_a_waiting_exclusive_request_cannot_be_overtaken()
    {
        using var shared = new SemaphoreSlim(1, 1);
        var gate = new ResourceGate(shared);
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
        Assert.Equal(1, shared.CurrentCount);
    }

    [Fact]
    public async Task Move_reserves_both_paths_together_and_directory_uploads_cover_descendants()
    {
        using var shared = new SemaphoreSlim(1, 1);
        var gate = new ResourceGate(shared, paths: true);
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
        using var shared = new SemaphoreSlim(1, 1);
        var gate = new ResourceGate(shared);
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
        Assert.Equal(1, shared.CurrentCount);
    }

    [Fact]
    public async Task Loader_gate_is_held_until_the_last_user_and_yielded_under_continuous_load()
    {
        using var shared = new SemaphoreSlim(1, 1);
        var gate = new ResourceGate(shared);
        using var first = await gate.EnterAsync(["one"], Token);
        var old = shared.WaitAsync(Token);
        for (int i = 1; i < ResourceGate.BatchSize; ++i)
        {
            using var independent = await gate.EnterAsync(["two"], Token).WaitAsync(Timeout, Token);
            Assert.False(old.IsCompleted);
        }
        var next = gate.EnterAsync(["three"], Token);
        Assert.False(next.IsCompleted);
        first.Dispose();
        await old.WaitAsync(Timeout, Token);
        Assert.False(next.IsCompleted);
        shared.Release();
        (await next.WaitAsync(Timeout, Token)).Dispose();
        Assert.Equal(1, shared.CurrentCount);
    }

    [Fact]
    public async Task Waiting_for_another_generation_is_cancellable_and_does_not_leak_reservations()
    {
        using var shared = new SemaphoreSlim(1, 1);
        var a = new ResourceGate(shared);
        var b = new ResourceGate(shared);
        using var first = await a.EnterAsync(["one"], Token);
        using var last = await a.EnterAsync(["two"], Token);
        using var cancel = new CancellationTokenSource();
        var pending = b.EnterAsync(["three"], cancel.Token);
        Assert.False(pending.IsCompleted);
        cancel.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
        var next = b.EnterAsync(["three"], Token);
        first.Dispose();
        Assert.False(next.IsCompleted);
        last.Dispose();
        (await next.WaitAsync(Timeout, Token)).Dispose();
        Assert.Equal(1, shared.CurrentCount);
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
        using var shared = new SemaphoreSlim(1, 1);
        var gate = new ResourceGate(shared);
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
        using var shared = new SemaphoreSlim(1, 1);
        var gate = new ResourceGate(shared);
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
        Assert.Equal(1, shared.CurrentCount);
    }
}
