using System.Text.Json;
using Microsoft.AspNetCore.Http;
using BorisType.CliLoader;
using Xunit;

namespace BorisType.RuntimeBootstrap.Tests;

public sealed class GenerationTests
{
    [Fact]
    public async Task Diagnostics_stay_available_when_work_budget_is_full_and_do_not_expose_user_data()
    {
        var dispatcher = new Dispatcher();
        var key = new string('a', 64);
        dispatcher.Add(key, Guid.NewGuid(), () => (ctx, next) => next(ctx));
        DefaultHttpContext Request(string route)
        {
            var ctx = new DefaultHttpContext();
            ctx.Request.Path = $"/api/boristype/builds/{key}/{route}";
            ctx.Request.Headers.Authorization = "secret";
            return ctx;
        }
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var first = Request("packages");
        first.Request.ContentLength = 40 * 1024 * 1024;
        var held = Enumerable.Range(0, 6).Select(_ => dispatcher.Dispatch(first, _ => resume.Task)).ToArray();
        var excess = Request("packages");
        excess.Request.ContentLength = first.Request.ContentLength;
        await dispatcher.Dispatch(excess, _ => throw new InvalidOperationException("dispatched"));
        Assert.Equal(429, excess.Response.StatusCode);
        Assert.Equal("not-attempted", excess.Response.Headers["X-BorisType-Dispatch"].ToString());
        var diag = Request("diagnostics");
        await dispatcher.Dispatch(diag, _ => Task.CompletedTask);
        Assert.Equal(200, diag.Response.StatusCode);
        var snapshot = JsonSerializer.SerializeToElement(dispatcher.Metrics(), JsonSerializerOptions.Web);
        Assert.DoesNotContain("secret", snapshot.GetRawText());
        Assert.Equal(6, snapshot.GetProperty("active").GetInt32());
        Assert.Equal(1, snapshot.GetProperty("rejected").GetInt32());
        resume.SetResult();
        await Task.WhenAll(held);
        var failed = Request("files");
        await dispatcher.Dispatch(failed, ctx => { ctx.Response.StatusCode = 503; return Task.CompletedTask; });
        var done = JsonSerializer.SerializeToElement(dispatcher.Metrics(), JsonSerializerOptions.Web);
        Assert.Equal(0, done.GetProperty("active").GetInt32());
        Assert.Equal(1, done.GetProperty("httpErrors").GetInt32());
        Assert.Equal(7, done.GetProperty("completed").GetInt32());
    }

    [Fact]
    public async Task Saturated_work_and_monitoring_pools_refuse_without_dispatch_and_recover()
    {
        var dispatcher = new Dispatcher();
        var key = new string('a', 64);
        dispatcher.Add(key, Guid.NewGuid(), () => (ctx, next) => next(ctx));
        DefaultHttpContext Request(string route)
        {
            var ctx = new DefaultHttpContext();
            ctx.Request.Path = $"/api/boristype/builds/{key}/{route}";
            return ctx;
        }
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var work = Enumerable.Range(0, 256).Select(_ => dispatcher.Dispatch(Request("files"), _ => resume.Task)).ToArray();
        var monitor = Enumerable.Range(0, 8).Select(_ => dispatcher.Dispatch(Request("status"), _ => resume.Task)).ToArray();
        Assert.All(work.Concat(monitor), task => Assert.False(task.IsCompleted));
        foreach (string route in new[] { "files", "diagnostics" })
        {
            var rejected = Request(route);
            await dispatcher.Dispatch(rejected, _ => throw new InvalidOperationException("dispatched"));
            Assert.Equal(429, rejected.Response.StatusCode);
            Assert.Equal("request-limit", rejected.Response.Headers["X-BorisType-Error"].ToString());
        }
        resume.SetResult();
        await Task.WhenAll(work.Concat(monitor));
        var after = Request("files");
        await dispatcher.Dispatch(after, _ => Task.CompletedTask);
        Assert.Equal(200, after.Response.StatusCode);
    }
}
