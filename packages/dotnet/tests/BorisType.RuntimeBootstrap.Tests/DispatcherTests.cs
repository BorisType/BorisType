using BorisType.CliLoader;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace BorisType.RuntimeBootstrap.Tests;

public sealed class DispatcherTests
{
    private static Task Unexpected(HttpContext _) => throw new InvalidOperationException("Unexpected continuation");

    [Fact]
    public async Task Switch_never_overlaps_an_old_request_or_strands_a_partially_uploaded_file()
    {
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int retired = 0;
        bool uploading = true;
        var first = new Release(new(2, 0, 12), Guid.NewGuid(), async (context, _) =>
        {
            await resume.Task;
            context.Response.StatusCode = 201;
        }, () => { retired++; return !uploading; });
        var second = new Release(new(2, 0, 13), Guid.NewGuid(), (context, _) =>
        {
            context.Response.StatusCode = 202;
            return Task.CompletedTask;
        }, () => true);
        var dispatcher = new Dispatcher(first);
        var request = new DefaultHttpContext();
        var pending = dispatcher.Dispatch(request, Unexpected);
        Assert.Equal("busy", dispatcher.Replace(second));
        Assert.Equal(0, retired);
        resume.SetResult();
        await pending;
        Assert.Equal(201, request.Response.StatusCode);
        Assert.Equal("busy", dispatcher.Replace(second));
        await dispatcher.Dispatch(request, Unexpected);
        Assert.Equal(201, request.Response.StatusCode);
        uploading = false;
        Assert.Equal("active", dispatcher.Replace(second));
        Assert.Equal("active", dispatcher.Replace(second));
        Assert.Equal("restart_required", dispatcher.Replace(first));
        Assert.Equal("restart_required", dispatcher.Replace(second with { BuildId = Guid.NewGuid() }));
        await dispatcher.Dispatch(request, Unexpected);
        Assert.Equal(202, request.Response.StatusCode);
        Assert.Equal(2, retired);
    }

    [Fact]
    public async Task Failed_request_releases_the_gate_and_the_new_handler_keeps_the_native_continuation()
    {
        var first = new Release(new(2, 0, 12), Guid.NewGuid(), (_, _) => throw new IOException(), () => true);
        var dispatcher = new Dispatcher(first);
        var request = new DefaultHttpContext();
        await Assert.ThrowsAsync<IOException>(() => dispatcher.Dispatch(request, Unexpected));
        Assert.Equal("active", dispatcher.Replace(first with { Version = new(2, 0, 13), Handle = (ctx, next) => next(ctx) }));
        await dispatcher.Dispatch(request, context => { context.Response.StatusCode = 204; return Task.CompletedTask; });
        Assert.Equal(204, request.Response.StatusCode);
    }
}
