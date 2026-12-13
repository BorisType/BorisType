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
        dispatcher.Add(1, first, () =>
        {
            loads++;
            return async (context, _) => { await resume.Task; context.Response.StatusCode = 201; };
        });
        Assert.Equal(0, loads);
        var one = Request("/api/boristype/v1/files");
        var pending = dispatcher.Dispatch(one, Unexpected);
        Assert.Equal(1, loads);
        dispatcher.Add(2, second, () => (context, _) => { context.Response.StatusCode = 202; return Task.CompletedTask; });
        var two = Request("/api/boristype/v2/files");
        await dispatcher.Dispatch(two, Unexpected);
        Assert.Equal(202, two.Response.StatusCode);
        Assert.False(pending.IsCompleted);
        resume.SetResult();
        await pending;
        Assert.Equal(201, one.Response.StatusCode);
        dispatcher.Add(1, first, () => throw new Exception("Replaced existing generation"));
        Assert.Throws<InvalidDataException>(() => dispatcher.Add(1, second, () => throw new Exception()));
        await dispatcher.Dispatch(one, Unexpected);
        Assert.Equal(201, one.Response.StatusCode);
        Assert.Equal(1, loads);
    }

    [Fact]
    public async Task Disabled_and_broken_generations_do_not_affect_another_handler()
    {
        var dispatcher = new Dispatcher();
        dispatcher.Disable(1);
        Assert.Throws<InvalidOperationException>(() => dispatcher.Add(1, Guid.NewGuid(), () => throw new Exception()));
        dispatcher.Add(2, Guid.NewGuid(), () => throw new InvalidDataException("Corrupt assembly"));
        dispatcher.Add(3, Guid.NewGuid(), () => (ctx, _) => Task.CompletedTask);
        Assert.Empty(dispatcher.Loaded);
        foreach (var (generation, status) in new[] { (1, 410), (2, 503), (3, 200), (2, 503) })
        {
            var request = Request($"/api/boristype/v{generation}/status");
            await dispatcher.Dispatch(request, Unexpected);
            Assert.Equal(status, request.Response.StatusCode);
        }
        Assert.Equal([1], dispatcher.Disabled);
        Assert.Equal([3], dispatcher.Loaded);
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
        dispatcher.Add(1, Guid.NewGuid(), () => throw new InvalidOperationException("Wrong handler"));
        var request = Request("/api/boristype/" + route);
        await dispatcher.Dispatch(request, Unexpected);
        Assert.Equal(404, request.Response.StatusCode);
    }

    [Fact]
    public async Task Compatibility_RPC_uses_the_selected_generation_or_v1_for_pre_loader_clients()
    {
        var dispatcher = new Dispatcher();
        foreach (int generation in new[] { 1, 2 })
            dispatcher.Add(generation, Guid.NewGuid(), () => (ctx, next) =>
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
