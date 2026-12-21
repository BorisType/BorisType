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
        var initial = new string('a', 64);
        int loads = 0;
        dispatcher.Add(initial, first, () =>
        {
            loads++;
            return async (context, _) => { await resume.Task; context.Response.StatusCode = 201; };
        });
        Assert.Equal(0, loads);
        var one = Request("/api/boristype/builds/" + initial + "/files");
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
        dispatcher.Add(initial, first, () => throw new Exception("Replaced existing generation"));
        Assert.Throws<InvalidDataException>(() => dispatcher.Add(initial, second, () => throw new Exception()));
        await dispatcher.Dispatch(one, Unexpected);
        Assert.Equal(201, one.Response.StatusCode);
        Assert.Equal(1, loads);
    }

    [Fact]
    public async Task Disabled_and_broken_generations_do_not_affect_another_handler()
    {
        var dispatcher = new Dispatcher();
        var disabled = new string('a', 64);
        var broken = new string('b', 64);
        var working = new string('c', 64);
        dispatcher.Disable(disabled);
        Assert.Throws<InvalidOperationException>(() => dispatcher.Add(disabled, Guid.NewGuid(), () => throw new Exception()));
        dispatcher.Add(broken, Guid.NewGuid(), () => throw new InvalidDataException("Corrupt assembly"));
        dispatcher.Add(working, Guid.NewGuid(), () => (ctx, _) => Task.CompletedTask);
        Assert.Empty(dispatcher.Loaded);
        foreach (var (generation, status) in new[] { (disabled, 410), (broken, 503), (working, 200), (broken, 503) })
        {
            var request = Request($"/api/boristype/builds/{generation}/status");
            await dispatcher.Dispatch(request, Unexpected);
            Assert.Equal(status, request.Response.StatusCode);
        }
        Assert.Equal([disabled], dispatcher.Disabled);
        Assert.Equal([working], dispatcher.Loaded);
    }

    [Fact]
    public async Task Only_full_canonical_build_ids_in_the_route_select_a_handler()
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
            await dispatcher.Dispatch(http, Unexpected);
            Assert.Equal(key == id ? 200 : 404, http.Response.StatusCode);
            await dispatcher.Dispatch(rpc, Unexpected);
            Assert.Equal(404, rpc.Response.StatusCode);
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

    private sealed class PreviousMapping
    {
        public static object CreateHandler() => throw new InvalidOperationException("Must never dispatch a v2 handler");
    }

    [Fact]
    public async Task Incompatible_handlers_are_not_run_or_reported_as_loaded()
    {
        var dispatcher = new Dispatcher();
        var id = new string('a', 64);
        dispatcher.Add(id, Guid.NewGuid(), () => dispatcher.Bind(typeof(PreviousMapping), (_, _, _) => new object()));
        Assert.Equal("incompatible-transport", dispatcher.Activate(id));
        dispatcher.Add("v11", Guid.NewGuid(), () => null);
        var legacy = Request("/api/boristype/v11/status");
        await dispatcher.Dispatch(legacy, Unexpected);
        Assert.Equal(409, legacy.Response.StatusCode);
        foreach (var route in new[] { "status", "objects/apply", "files" })
        {
            var request = Request($"/api/boristype/builds/{id}/{route}");
            await dispatcher.Dispatch(request, Unexpected);
            Assert.Equal(409, request.Response.StatusCode);
            Assert.Equal("incompatible-transport", request.Response.Headers["X-BorisType-Error"].ToString());
            Assert.Equal("not-attempted", request.Response.Headers["X-BorisType-Dispatch"].ToString());
        }
        Assert.Empty(dispatcher.Loaded);
    }

    private sealed class Mapping
    {
        public static Func<HttpContext, RequestDelegate, Task> CreateHandlerV4(
            Func<string, string[]?, HttpContext, Task<IDisposable?>> reserve,
            SemaphoreSlim warmup, SemaphoreSlim uploads, Func<string, string, bool, object> diagnostics) => async (ctx, next) =>
        {
            ctx.Items["warmup"] = warmup;
            ctx.Items["uploads"] = uploads;
            ctx.Items["generation"] = diagnostics("status", "", false);
            using var held = await reserve("objects", [(string)ctx.Items["id"]!], ctx);
            if (held != null) await next(ctx);
        };
    }

    [Fact]
    public async Task Two_generations_share_reservations_warmup_and_upload_capacity()
    {
        var dispatcher = new Dispatcher();
        var a = new string('a', 64);
        var b = new string('b', 64);
        foreach (var id in new[] { a, b })
            dispatcher.Add(id, Guid.NewGuid(), () => dispatcher.Bind(typeof(Mapping), (_, _, _) => id));
        DefaultHttpContext Call(string generation, string id)
        {
            var ctx = Request($"/api/boristype/builds/{generation}/objects/apply");
            ctx.Items["id"] = id;
            return ctx;
        }
        Assert.Equal("active", dispatcher.Activate(a));
        Assert.Equal([a], dispatcher.Loaded);
        var first = Call(a, "1");
        var same = Call(b, "1");
        var other = Call(b, "2");
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var held = dispatcher.Dispatch(first, _ => resume.Task);
        var waiting = dispatcher.Dispatch(same, _ => Task.CompletedTask);
        Assert.False(waiting.IsCompleted);
        await dispatcher.Dispatch(other, _ => Task.CompletedTask).WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.Equal(a, first.Items["generation"]);
        Assert.Equal(b, other.Items["generation"]);
        Assert.Same(first.Items["warmup"], other.Items["warmup"]);
        Assert.Same(first.Items["uploads"], other.Items["uploads"]);
        Assert.Equal(1, Assert.IsType<SemaphoreSlim>(first.Items["warmup"]).CurrentCount);
        Assert.Equal(16, Assert.IsType<SemaphoreSlim>(first.Items["uploads"]).CurrentCount);
        Assert.False(waiting.IsCompleted);
        resume.SetResult();
        await Task.WhenAll(held, waiting).WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Dispatcher_never_holds_the_first_query_during_user_code_or_replays_a_failure()
    {
        var dispatcher = new Dispatcher();
        var id = new string('a', 64);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int calls = 0;
        dispatcher.Add(id, Guid.NewGuid(), () => async (context, _) =>
        {
            if (++calls == 1)
            {
                await resume.Task;
                context.Response.StatusCode = 503;
            }
        });
        DefaultHttpContext Query()
        {
            var ctx = Request($"/api/boristype/builds/{id}/xquery");
            ctx.Request.Method = "POST";
            return ctx;
        }
        var first = Query();
        var pending = dispatcher.Dispatch(first, Unexpected);
        var second = dispatcher.Dispatch(Query(), Unexpected);
        Assert.True(second.IsCompletedSuccessfully);
        resume.SetResult();
        await Task.WhenAll(pending, second);
        Assert.Equal(503, first.Response.StatusCode);
        Assert.Equal(2, calls);
    }
}
