using System.Text.Json;
using Datex.Global;

namespace BorisType.CliTransport;

internal static class WritableObjectForms
{
    private const string Policy = "x-local://components/bt_cli_transport_v1/writable-object-forms.json";

    // Only the deployment owner selects the data forms whose write hooks, fields
    // and other side effects are appropriate for this node's direct API.
    internal static Dictionary<string, string> Read(DatexGlobal scope)
    {
        var path = FileEndpoint.Resolve(scope, Policy);
        var writableRoot = FileEndpoint.Resolve(scope, FileEndpoint.RootUrl);
        if (FileEndpoint.Contains(writableRoot, path)) throw new UnauthorizedAccessException();
        var urls = JsonSerializer.Deserialize<string[]>(TransferFiles.ReadBounded(path, 65536));
        if (urls == null || urls.Length > 128) throw new InvalidDataException("Invalid writable form policy");
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var url in urls)
        {
            var form = ObjectReadEndpoint.FetchForm(scope, url, false);
            if (form == null || form.IsCatalog || form.Url != url || !result.TryAdd(form.Root, url))
                throw new InvalidDataException("Expected a registered, unambiguous document form");
        }
        return result;
    }
}
