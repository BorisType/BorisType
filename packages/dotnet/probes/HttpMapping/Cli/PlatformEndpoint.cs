using System.Text.Json;
using Datex.Global;
using Microsoft.AspNetCore.Http;

namespace BorisType.CliTransport;

// Only installed operations can be reached from these paths. Handler and library names are server-owned.
internal static class PlatformEndpoint
{
    static PlatformEndpoint() { }
    internal sealed record Operation(int MaxBytes, Func<DatexGlobal, JsonElement, string> Run,
        ResourceGate? Gate = null, Func<JsonElement, string[]?>? Keys = null);
    private static readonly Dictionary<string, Operation> Operations = new(StringComparer.Ordinal)
    {
        ["/objects/mutate"] = new(4 * 1024 * 1024, ObjectMutationEndpoint.Run, ObjectEndpoint.Writes, RequestKeys.Object),
        ["/custom-fields"] = new(2 * 1024 * 1024, CustomFieldsEndpoint.Run, new(TransportRelease.Gate("custom-fields", 1)), RequestKeys.CustomFields),
        ["/packages"] = new(40 * 1024 * 1024, PackagesEndpoint.Run, new(TransportRelease.Gate("packages", 1)), RequestKeys.Package),
        ["/cache"] = new(4096, CacheEndpoint.Run, new(TransportRelease.Gate("cache", 1)), RequestKeys.ById),
        ["/resources/inspect"] = new(16 * 1024, ResourceEndpoint.Run),
        ["/execute"] = new(8 * 1024 * 1024, ExecuteEndpoint.Run),
        ["/xquery"] = new(512 * 1024, QueryEndpoint.Run),
        ["/agents/run"] = new(1024 * 1024, AgentEndpoint.Run)
    };

    internal static Operation? Find(PathString path) => Operations.GetValueOrDefault(path.Value ?? "");

    private static bool UniqueProperties(JsonElement element)
    {
        if (element.ValueKind == JsonValueKind.Array)
            return element.EnumerateArray().All(UniqueProperties);
        if (element.ValueKind != JsonValueKind.Object) return true;
        var keys = new HashSet<string>(StringComparer.Ordinal);
        return element.EnumerateObject().All(property => keys.Add(property.Name) && UniqueProperties(property.Value));
    }

    internal static async Task Handle(HttpContext context, Operation operation)
    {
        var request = context.Request;
        var response = context.Response;
        response.Headers["X-BorisType-Platform"] = "1";
        response.Headers["X-BorisType-Dispatch"] = "not-attempted";
        response.Headers.CacheControl = "no-store";
        if (!HttpMethods.IsPost(request.Method)) { response.Headers.Allow = "POST"; response.StatusCode = 405; return; }
        if (request.QueryString.HasValue || !request.HasJsonContentType() || request.Headers.ContainsKey("Content-Encoding"))
        { response.StatusCode = 400; return; }
        if (request.ContentLength is null) { response.StatusCode = 411; return; }
        if (request.ContentLength > operation.MaxBytes) { response.StatusCode = 413; return; }
        string? json = null;
        try
        {
            using var body = await JsonDocument.ParseAsync(request.Body, cancellationToken: context.RequestAborted);
            if (body.RootElement.ValueKind != JsonValueKind.Object || !UniqueProperties(body.RootElement))
            { response.StatusCode = 400; return; }
            using var held = operation.Gate == null ? null :
                await operation.Gate.EnterAsync(operation.Keys?.Invoke(body.RootElement), context.RequestAborted);
            var status = await AdminAccess.CheckAsync(request, (scope, actor) =>
            {
                AdminAccess.BindAuthor(scope, actor);
                response.Headers.Remove("X-BorisType-Dispatch");
                json = operation.Run(scope, body.RootElement);
            });
            if (status != 204)
            {
                if (status == 401) response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
                response.StatusCode = status;
                return;
            }
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested) { return; }
        catch (Exception error) when (error is JsonException or InvalidDataException or ArgumentException or KeyNotFoundException or FormatException)
        { response.StatusCode = 400; return; }
        // Only the admission check returns 401/403. An exception in a running
        // operation can follow a native side effect, including during cleanup.
        catch (Exception) { response.StatusCode = 503; return; }
        response.ContentType = "application/json; charset=utf-8";
        await response.WriteAsync(json ?? throw new InvalidDataException("Missing platform result"), context.RequestAborted);
    }
}
