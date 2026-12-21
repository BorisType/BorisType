using System.Text.Json;
using BorisType.FileSystem;
using Datex.Core;
using Datex.Global;
using Microsoft.AspNetCore.Http;

namespace BorisType.CliTransport;

internal static class FileEndpoint
{
    static FileEndpoint() { }
    private const int MaxRequestBytes = 9 * 1024 * 1024;
    internal const string RootUrl = "x-local://";
    private static readonly Lazy<bool> FileApiReady = new(() =>
    {
        using var metadata = JsonDocument.Parse(LibraryInfo.GetMetadataJson());
        return metadata.RootElement.GetProperty("apiVersion").GetInt32() == 2;
    });
    private sealed record FileCall(string Method, string Path, string? Destination, JsonElement Options, long Actor, string[] Reserved);

    internal static async Task Handle(HttpContext context)
    {
        var request = context.Request;
        var response = context.Response;
        response.Headers["X-BorisType-Files"] = "1";
        response.Headers.CacheControl = "no-store";
        if (!HttpMethods.IsPost(request.Method))
        {
            response.Headers.Allow = "POST";
            response.StatusCode = 405;
            return;
        }
        if (request.QueryString.HasValue || !request.HasJsonContentType() || request.Headers.ContainsKey("Content-Encoding"))
        { response.StatusCode = 400; return; }
        if (request.ContentLength is null) { response.StatusCode = 411; return; }
        if (request.ContentLength > MaxRequestBytes) { response.StatusCode = 413; return; }

        string? result = null;
        try
        {
            using var body = await JsonDocument.ParseAsync(request.Body, cancellationToken: context.RequestAborted);
            FileCall? call = null;
            int admission = await AdminAccess.CheckAsync(request, (scope, actor) => call = ResolveCall(scope, actor, body.RootElement));
            if (admission != 204)
            {
                if (admission == 401) response.Headers.WWWAuthenticate = "Basic realm=\"WebSoft HCM\", charset=\"UTF-8\"";
                response.StatusCode = admission;
                return;
            }
            try
            {
                if (!FileApiReady.Value) { response.StatusCode = 503; return; }
            }
            catch (Exception) { response.StatusCode = 503; return; }
            if (call!.Method is "WriteJson" or "EditJson" or "WriteTextJson" or "EditTextJson" or "DeleteJson" or "CreateDirectoryJson" or "MoveJson" or "UploadFinish")
            {
                string[] targets = call.Method switch
                {
                    "MoveJson" => [call.Path, call.Destination!],
                    "UploadFinish" => Uploads.Targets(call.Actor, call.Path, call.Options),
                    _ => [call.Path]
                };
                // Short names and other Windows aliases can refer to the same entry.
                // A staging name can also belong to a different mutation in this directory.
                bool exclusive = !OperatingSystem.IsLinux() || targets.Any(path =>
                    path.Contains("/.boristype-", StringComparison.Ordinal));
                using var held = await TransportRelease.Reserve("files", exclusive ? null : targets, context);
                if (held == null) return;
                context.RequestAborted.ThrowIfCancellationRequested();
                result = Execute(call, context.RequestAborted);
            }
            else result = Execute(call, context.RequestAborted);
        }
        catch (Exception error) when (error is JsonException or InvalidDataException or ArgumentException or KeyNotFoundException or FormatException or InvalidOperationException)
        { response.StatusCode = 400; return; }
        catch (UnauthorizedAccessException) { response.StatusCode = 403; return; }
        catch (FileNotFoundException) { response.StatusCode = 404; return; }
        catch (DirectoryNotFoundException) { response.StatusCode = 404; return; }
        catch (IOException) { response.StatusCode = 409; return; }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested) { return; }
        catch (Exception) { response.StatusCode = 503; return; }

        response.ContentType = "application/json; charset=utf-8";
        await response.WriteAsync(result!, context.RequestAborted);
    }

    private static FileCall ResolveCall(DatexGlobal scope, long actor, JsonElement body)
    {
        if (body.ValueKind != JsonValueKind.Object || body.GetProperty("method").ValueKind != JsonValueKind.String ||
            body.GetProperty("options").ValueKind != JsonValueKind.Object)
            throw new InvalidDataException();
        var method = body.GetProperty("method").GetString()!;
        var options = body.GetProperty("options");
        var root = ApplicationRoot(scope);
        var reserved = ReservedPaths(scope, root);
        bool transfer = method is "DownloadInfo" or "DownloadChunk" or "UploadPlan" or "UploadBegin" or "UploadChunk" or "UploadFinish" or "UploadCancel";
        var path = ResolveDataPath(scope, root, body.GetProperty("path"), transfer);
        var destination = method == "MoveJson" ? ResolveDataPath(scope, root, options.GetProperty("destination")) : null;
        CheckAccess(path, reserved, recursive: method == "FindJson");
        if (destination != null) CheckAccess(destination, reserved);
        if (method is "DownloadInfo" or "DownloadChunk") CheckAccess(TransferFiles.DownloadPath(path, options), reserved);
        return new FileCall(method, path, destination, options, actor, reserved);
    }

    private static string Execute(FileCall call, CancellationToken cancellation)
    {
        var (method, path, destination, options, actor, reserved) = call;
        var json = options.GetRawText();
        return method switch
        {
            "ReadJson" => Files.ReadJson(path, json),
            "WriteJson" => Files.WriteJsonLocked(path, json),
            "EditJson" => Files.EditJsonLocked(path, json),
            "WriteTextJson" => Files.WriteTextJsonLocked(path, json),
            "EditTextJson" => Files.EditTextJsonLocked(path, json),
            "ListJson" => Files.ListJson(path, json),
            "DeleteJson" => Files.DeleteJsonLocked(path, json),
            "CreateDirectoryJson" => Files.CreateDirectoryJsonLocked(path, json),
            "InfoJson" => Files.InfoJson(path, json),
            "MoveJson" => Files.MoveJsonLocked(path, JsonSerializer.Serialize(new { destination })),
            "FindJson" => Search.FindJsonWithCancellation(path, json, cancellation),
            "DownloadInfo" => TransferFiles.Info(path, options),
            "DownloadChunk" => TransferFiles.Read(path, options),
            "UploadPlan" => Uploads.Begin(actor, path, options, resolved => CheckAccess(resolved, reserved), plan: true, cancellation),
            "UploadBegin" => Uploads.Begin(actor, path, options, resolved => CheckAccess(resolved, reserved)),
            "UploadChunk" => Uploads.Append(actor, path, options),
            "UploadFinish" => Uploads.Finish(actor, path, options),
            "UploadCancel" => Uploads.Cancel(actor, path, options),
            _ => throw new InvalidDataException()
        };
    }

    internal static string[] ReservedPaths(DatexGlobal scope, string root) => [
        Resolve(scope, "x-local://components/bt_cli_transport_v1/"),
        Resolve(scope, "x-local://trash/boristype_packages/"),
        Path.Combine(root, "dotnetcore", "shared", ".boristype-runtime"),
        Path.Combine(root, "components", ".boristype-cli-installer"),
        Path.Combine(root, ".boristype-cli-installer")
    ];

    internal static void CheckAccess(string path, string[] reserved, bool recursive = false)
    {
        if (reserved.Any(directory => Contains(directory, path) || recursive && Contains(path, directory)))
            throw new UnauthorizedAccessException("Path includes transport or package state");
    }

    internal static string ApplicationRoot(DatexGlobal scope) =>
        scope.Invoke(BmCallType.Method, "CallCodeUrlFunction", [TransportRelease.LibraryRoot + "access.bs", "application_root"], typeof(string)) is string path && Path.IsPathFullyQualified(path)
            ? Path.GetFullPath(path) : throw new InvalidDataException("HCM did not return an absolute application directory");

    internal static bool Contains(string parent, string path)
    {
        var relative = Path.GetRelativePath(parent, path);
        return !Path.IsPathRooted(relative) && relative != ".." && !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal);
    }

    internal static string Resolve(DatexGlobal scope, string url) =>
        scope.Invoke(BmCallType.Method, "UrlToFilePath", [url], typeof(string)) is string path && Path.IsPathFullyQualified(path)
            ? Path.GetFullPath(path) : throw new InvalidDataException();

    private static string ResolveDataPath(DatexGlobal scope, string root, JsonElement input, bool transfer = false)
    {
        if (input.ValueKind != JsonValueKind.String) throw new InvalidDataException();
        var url = input.GetString()!;
        if (url.Length > 4096 || url.IndexOfAny(['\0', '?', '#']) >= 0) throw new InvalidDataException();
        string full;
        if (url == RootUrl) full = root;
        else if (url.StartsWith("x-local://", StringComparison.Ordinal) ||
            transfer && (url.StartsWith("file://", StringComparison.Ordinal) || url.StartsWith("x-app://", StringComparison.Ordinal)))
            full = Resolve(scope, url);
        else if (transfer && Path.IsPathFullyQualified(url)) full = Path.GetFullPath(url);
        else throw new UnauthorizedAccessException();
        var relative = Path.GetRelativePath(root, full);
        if (Path.IsPathRooted(relative) || relative == ".." || relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal))
            throw new UnauthorizedAccessException();
        if (OperatingSystem.IsWindows() && relative != ".")
            foreach (var segment in relative.Split(Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
                TransferFiles.Segment(segment);
        return full;
    }
}
