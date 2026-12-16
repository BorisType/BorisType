using BorisType.CliLoader;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace BorisType.RuntimeBootstrap.Tests;

public sealed class DispatcherTests
{
    private static Task Unexpected(HttpContext _) => throw new InvalidOperationException("Unexpected continuation");

    private static DefaultHttpContext Request(string path)
    {
        var ctx = new DefaultHttpContext();
        ctx.Request.Path = path;
        return ctx;
    }

    [Fact]
    public async Task Adding_a_generation_never_waits_for_or_redirects_a_running_request()
    {
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var dispatcher = new Dispatcher();
        var first = Guid.NewGuid();
        var second = Guid.NewGuid();
        int loads = 0;
        dispatcher.Add("v1", first, () =>
        {
            loads++;
            return async (context, _) => { await resume.Task; context.Response.StatusCode = 201; };
        });
        Assert.Equal(0, loads);
        var one = Request("/api/boristype/v1/files");
        var pending = dispatcher.Dispatch(one, Unexpected);
        Assert.Equal(1, loads);
        var id = new string('b', 64);
        dispatcher.Add(id, second, () => (context, _) => { context.Response.StatusCode = 202; return Task.CompletedTask; });
        var two = Request("/api/boristype/builds/" + id + "/files");
        await dispatcher.Dispatch(two, Unexpected);
        Assert.Equal(202, two.Response.StatusCode);
        Assert.False(pending.IsCompleted);
        resume.SetResult();
        await pending;
        Assert.Equal(201, one.Response.StatusCode);
        dispatcher.Add("v1", first, () => throw new Exception("Replaced existing generation"));
        Assert.Throws<InvalidDataException>(() => dispatcher.Add("v1", second, () => throw new Exception()));
        await dispatcher.Dispatch(one, Unexpected);
        Assert.Equal(201, one.Response.StatusCode);
        Assert.Equal(1, loads);
    }

    [Fact]
    public async Task Disabled_and_broken_generations_do_not_affect_another_handler()
    {
        var dispatcher = new Dispatcher();
        dispatcher.Disable("v1");
        Assert.Throws<InvalidOperationException>(() => dispatcher.Add("v1", Guid.NewGuid(), () => throw new Exception()));
        dispatcher.Add("v2", Guid.NewGuid(), () => throw new InvalidDataException("Corrupt assembly"));
        dispatcher.Add("v3", Guid.NewGuid(), () => (ctx, _) => Task.CompletedTask);
        Assert.Empty(dispatcher.Loaded);
        foreach (var (generation, status) in new[] { (1, 410), (2, 503), (3, 200), (2, 503) })
        {
            var request = Request($"/api/boristype/v{generation}/status");
            await dispatcher.Dispatch(request, Unexpected);
            Assert.Equal(status, request.Response.StatusCode);
        }
        Assert.Equal(["v1"], dispatcher.Disabled);
        Assert.Equal(["v3"], dispatcher.Loaded);
    }

    [Fact]
    public async Task Only_full_canonical_build_ids_select_a_handler_for_HTTP_and_RPC()
    {
        var dispatcher = new Dispatcher();
        var id = new string('c', 64);
        dispatcher.Add(id, Guid.NewGuid(), () => (ctx, _) => Task.CompletedTask);
        dispatcher.Add("v1", Guid.NewGuid(), () => throw new Exception("Wrong fallback"));
        foreach (var key in new[] { id, id[..12], id.ToUpperInvariant(), id + "0", "v1", "", "11", id + "," + id })
        {
            var http = Request("/api/boristype/builds/" + key + "/status");
            var rpc = Request("/api/spxml/CallMethod");
            rpc.Request.Headers["X-BorisType-Generation"] = key;
            foreach (var request in new[] { http, rpc })
            {
                await dispatcher.Dispatch(request, Unexpected);
                Assert.Equal(key == id ? 200 : 404, request.Response.StatusCode);
            }
        }
    }

    [Theory]
    [InlineData("v01/files")]
    [InlineData("v1a/status")]
    [InlineData("v10/files")]
    [InlineData("v0/files")]
    [InlineData("v+1/files")]
    [InlineData("files")]
    public async Task Missing_or_noncanonical_generations_do_not_fall_back(string route)
    {
        var dispatcher = new Dispatcher();
        dispatcher.Add("v1", Guid.NewGuid(), () => throw new InvalidOperationException("Wrong handler"));
        var request = Request("/api/boristype/" + route);
        await dispatcher.Dispatch(request, Unexpected);
        Assert.Equal(404, request.Response.StatusCode);
    }

    [Fact]
    public async Task Compatibility_RPC_uses_the_selected_generation_or_v1_for_pre_loader_clients()
    {
        var dispatcher = new Dispatcher();
        foreach (int generation in new[] { 1, 2 })
            dispatcher.Add("v" + generation, Guid.NewGuid(), () => (ctx, next) =>
            {
                ctx.Response.StatusCode = 200 + generation;
                return next(ctx);
            });
        var request = Request("/api/spxml/CallMethod");
        await dispatcher.Dispatch(request, _ => Task.CompletedTask);
        Assert.Equal(201, request.Response.StatusCode);
        request.Request.Headers["X-BorisType-Generation"] = "2";
        await dispatcher.Dispatch(request, _ => Task.CompletedTask);
        Assert.Equal(202, request.Response.StatusCode);
    }

    [Fact]
    public async Task Only_cold_query_handlers_wait_for_one_another_and_failed_requests_are_not_replayed()
    {
        var dispatcher = new Dispatcher();
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int calls = 0;
        var id = new string('a', 64);
        foreach (var key in new[] { "v11", id })
            dispatcher.Add(key, Guid.NewGuid(), () => async (ctx, _) =>
            {
                if (Interlocked.Increment(ref calls) == 1)
                {
                    await resume.Task;
                    ctx.Response.StatusCode = 503;
                }
            });
        Task Query(string path)
        {
            var context = Request("/api/boristype/" + path + "/xquery");
            context.Request.Method = "POST";
            return dispatcher.Dispatch(context, Unexpected);
        }
        var first = Query("v11");
        var second = Query("builds/" + id);
        Assert.Equal(1, calls);
        resume.SetResult();
        await Task.WhenAll(first, second);
        Assert.Equal(2, calls);

        resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        calls = 0;
        var retry = Query("v11");
        var warm = Query("builds/" + id);
        Assert.True(warm.IsCompletedSuccessfully);
        Assert.Equal(2, calls);
        resume.SetResult();
        await retry;
    }

    [Fact]
    public void Write_gates_and_upload_slots_are_shared_across_generations()
    {
        var dispatcher = new Dispatcher();
        var first = dispatcher.Gate("files", 1);
        Assert.True(first.Wait(0, TestContext.Current.CancellationToken));
        Assert.False(dispatcher.Gate("files", 1).Wait(0, TestContext.Current.CancellationToken));
        Assert.True(dispatcher.Gate("objects", 1).Wait(0, TestContext.Current.CancellationToken));
        Assert.True(dispatcher.Gate("uploads", 16).Wait(0, TestContext.Current.CancellationToken));
        Assert.Equal(15, dispatcher.Gate("uploads", 16).CurrentCount);
    }
}
