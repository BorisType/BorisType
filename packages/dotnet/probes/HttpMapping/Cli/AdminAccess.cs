using System.Net.Http.Headers;
using System.Text;
using Datex.Core;
using Datex.Global;
using Datex.XHTTP;
using Microsoft.AspNetCore.Http;

namespace BorisType.CliTransport;

internal static class AdminAccess
{
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private static readonly string Policy = TransportRelease.LibraryRoot + "access.bs";

    internal static readonly ScriptWarmup Warmup = new(TransportRelease.Warmup);
    static AdminAccess() { }

    internal static async ValueTask<int> CheckAsync(HttpRequest request, Action<DatexGlobal, long>? onAdmitted = null, bool diagnosticsOnly = false)
    {
        if (request.Headers.ContainsKey("Cookie") || request.Headers.Authorization.Count != 1 ||
            !AuthenticationHeaderValue.TryParse(request.Headers.Authorization, out var header) ||
            !string.Equals(header.Scheme, "Basic", StringComparison.OrdinalIgnoreCase) || string.IsNullOrEmpty(header.Parameter))
            return StatusCodes.Status401Unauthorized;

        string credentials;
        try { credentials = Utf8.GetString(Convert.FromBase64String(header.Parameter)); }
        catch (FormatException) { return StatusCodes.Status401Unauthorized; }
        catch (DecoderFallbackException) { return StatusCodes.Status401Unauthorized; }
        var split = credentials.IndexOf(':');
        if (split < 1 || split == credentials.Length - 1 || credentials.Any(c => c < ' ' || c == '\u007f'))
            return StatusCodes.Status401Unauthorized;

        // Serialize the first use of access.bs too. Never await with a live native scope.
        using var attempt = await Warmup.EnterAsync(request.HttpContext.RequestAborted);
        return CheckNative(request, credentials, split, diagnosticsOnly ? null : attempt, onAdmitted);
    }

    private static int CheckNative(HttpRequest request, string credentials, int split, ScriptWarmup.Attempt? attempt,
        Action<DatexGlobal, long>? onAdmitted)
    {
        // Keep the native request on this thread. The callback and all native object handles must stay in this scope.
        var parent = StaticPrime.globalEnv.globalEnvObjectPtr;
        if (parent == IntPtr.Zero) return StatusCodes.Status503ServiceUnavailable;
        var env = Middleware.CreateEnv(parent);
        if (env == IntPtr.Zero) return StatusCodes.Status503ServiceUnavailable;
        try
        {
            var stub = Middleware.BeginStubRequest(env, request.Method, 0L);
            if (stub == IntPtr.Zero) return StatusCodes.Status503ServiceUnavailable;
            try
            {
                using var scope = new DatexGlobal(env, IntPtr.Zero) { DisposeOnReturn = false };
                var status = scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
                    [Policy, "check_access", credentials[..split], credentials[(split + 1)..]], typeof(string)) as string;
                if (status?.StartsWith("admin:", StringComparison.Ordinal) == true &&
                    long.TryParse(status.AsSpan(6), System.Globalization.CultureInfo.InvariantCulture, out var actor) && actor != 0)
                {
                    if (attempt != null)
                    {
                        string? failed = attempt.Initialize(file => scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
                            [TransportRelease.LibraryRoot + file, "BtInitialize"], typeof(string)) as string);
                        if (failed != null)
                        {
                            request.HttpContext.Response.Headers["X-BorisType-Warmup"] = failed;
                            request.HttpContext.Response.Headers["X-BorisType-Dispatch"] = "not-attempted";
                            return StatusCodes.Status503ServiceUnavailable;
                        }
                    }
                    request.HttpContext.RequestAborted.ThrowIfCancellationRequested();
                    onAdmitted?.Invoke(scope, actor);
                    return StatusCodes.Status204NoContent;
                }
                return status switch
                {
                    "401" => StatusCodes.Status401Unauthorized,
                    "403" => StatusCodes.Status403Forbidden,
                    _ => StatusCodes.Status503ServiceUnavailable
                };
            }
            finally { Middleware.EndStubRequest(env, stub); }
        }
        finally { Middleware.DropEnv(env); }
    }

    internal static void BindAuthor(DatexGlobal scope, long actor)
    {
        if (scope.Invoke(BmCallType.GetProperty, "LdsCurUserID", null, typeof(long)) is long inherited && inherited != 0)
            throw new InvalidOperationException("Request already has an author");
        using var account = scope.OpenDoc(actor);
        if (account.DocID != actor || account.TopElem.Name != "collaborator")
            throw new InvalidOperationException("Authenticated employee is unavailable");
        using var loginField = account.TopElem["login"];
        var login = (string)loginField;
        if (string.IsNullOrWhiteSpace(login)) throw new InvalidOperationException("Missing employee login");
        using IDisposable requestHandle = scope.Proxy.CurRequest;
        dynamic request = requestHandle;
        request.AuthUserID = actor;
        request.AuthLogin = login;
        if ((long)request.AuthUserID != actor || scope.Request.AuthLogin != login ||
            scope.Invoke(BmCallType.GetProperty, "LdsCurUserID", null, typeof(long)) is not long current || current != actor)
            throw new InvalidOperationException("Author missing from the native request");
    }
}
