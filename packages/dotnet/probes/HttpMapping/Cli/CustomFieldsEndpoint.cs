using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Datex.Core;
using Datex.Global;

namespace BorisType.CliTransport;

internal static class CustomFieldsEndpoint
{
    private const string Library = "x-local://components/bt_cli_transport_v1/spxml/custom-field-definitions.bs";

    internal static string Run(DatexGlobal scope, JsonElement input)
    {
        string operation = Text(input, "operation", 12);
        if (operation == "list")
        {
            Keys(input, "operation", "objectType", "offset", "limit");
            ObjectType(input);
            Require(input.GetProperty("offset").GetInt64() is >= 0 and <= 9007199254740991 &&
                input.GetProperty("limit").GetInt32() is >= 1 and <= 100);
        }
        else
        {
            Require(operation is "get" or "patch");
            var target = input.GetProperty("scope");
            Keys(target, "objectType", "templateId");
            ObjectType(target);
            if (target.TryGetProperty("templateId", out var id)) Require(Id(id));
            if (operation == "get") Keys(input, "operation", "scope");
            else
            {
                Keys(input, "operation", "scope", "operations", "dryRun", "expected");
                _ = input.GetProperty("dryRun").GetBoolean();
                var expected = input.GetProperty("expected");
                Keys(expected, "url", "xml");
                _ = Text(expected, "url", 2048);
                _ = Text(expected, "xml", 512 * 1024);
                var changes = input.GetProperty("operations");
                Require(changes.GetArrayLength() is >= 1 and <= 100);
                foreach (var change in changes.EnumerateArray()) CheckChange(change);
                if (!ExpressionsAllowed(scope, changes))
                    return JsonSerializer.Serialize(new { ok = false, phase = "validate", writeStatus = "not_attempted",
                        error = new { code = "ExpressionNotDeployed", message = "Install this native expression in the component's custom-field-expressions.json before using it." } });
            }
        }
        // WebSoft resolves the actor, registry and cache in the authenticated native scope.
        return (string)scope.Invoke(BmCallType.Method, "CallCodeUrlFunction",
            [Library, "BtReadOrPatchCustomFields", input.GetRawText()], typeof(string));
    }

    // These three settings are evaluated by WebSoft when a form is used.
    // Empty values clear a setting. A deployed expression is specific to its native use.
    private static bool ExpressionsAllowed(DatexGlobal scope, JsonElement changes)
    {
        var expressions = changes.EnumerateArray().Where(change => change.GetProperty("op").ValueEquals("upsertField"))
            .SelectMany(change => change.GetProperty("set").EnumerateObject()).Where(property =>
            property.Name is ("catalogFilter" or "defaultValueFormula" or "validationCondition") &&
            !string.IsNullOrEmpty(property.Value.GetString())).ToArray();
        if (expressions.Length == 0) return true;
        var path = FileEndpoint.Resolve(scope, "x-local://components/bt_cli_transport_v1/custom-field-expressions.json");
        if (FileEndpoint.Contains(FileEndpoint.Resolve(scope, FileEndpoint.RootUrl), path)) throw new UnauthorizedAccessException();
        using var policy = JsonDocument.Parse(TransferFiles.ReadBounded(path, 256 * 1024));
        return expressions.All(property => policy.RootElement.TryGetProperty(property.Name, out var values) &&
            values.ValueKind == JsonValueKind.Array && values.EnumerateArray().Any(value => value.ValueEquals(property.Value.GetString())));
    }

    private static void CheckChange(JsonElement change)
    {
        var op = Text(change, "op", 32);
        if (op == "removeTemplate") { Keys(change, "op"); return; }
        var key = op switch {
            "upsertField" or "renameField" or "removeField" or "moveField" => "name",
            "upsertPage" or "removePage" or "movePage" => "id",
            _ => throw new InvalidDataException()
        };
        string name = Key(change, key);
        switch (op)
        {
            case "removeField": case "removePage":
                Keys(change, "op", key);
                break;
            case "renameField":
                Keys(change, "op", key, "newName");
                string renamed = Key(change, "newName");
                Require(renamed != name && Regex.IsMatch(renamed, @"\A[A-Za-z][A-Za-z0-9_]*\z"));
                break;
            case "moveField": case "movePage":
                Keys(change, "op", key, "before", "after");
                bool before = change.TryGetProperty("before", out _);
                Require(before != change.TryGetProperty("after", out _) && name != Key(change, before ? "before" : "after"));
                break;
            default:
                Keys(change, "op", key, "set");
                foreach (var property in change.GetProperty("set").EnumerateObject()) CheckSetting(property, op == "upsertPage");
                break;
        }
    }

    private static void CheckSetting(JsonProperty property, bool page)
    {
        var value = property.Value;
        switch (property.Name)
        {
            case "title": Require(ValidText(value)); return;
            case "accessRole" when page: Require(value.ValueKind == JsonValueKind.Null || ValidKey(value)); return;
            case "accessGroupId" when page: Require(value.ValueKind == JsonValueKind.Null || Id(value)); return;
        }
        Require(!page);
        switch (property.Name)
        {
            case "type": Require(ValidKey(value)); break;
            case "required": case "showOnPortal": _ = value.GetBoolean(); break;
            case "pageId": case "catalog": Require(value.ValueKind == JsonValueKind.Null || ValidKey(value)); break;
            case "options": CheckStrings(value); break;
            case "visibilityConditions": CheckConditions(value); break;
            case "catalogFilter": case "validationCondition": case "defaultValueFormula":
            case "comment": case "width": case "height": case "visualClass": case "maxChars":
                Require(value.ValueKind == JsonValueKind.Null || ValidText(value)); break;
            default: throw new InvalidDataException();
        }
    }

    private static void CheckConditions(JsonElement value)
    {
        Require(value.GetArrayLength() <= 256);
        int brackets = 0;
        foreach (var row in value.EnumerateArray())
        {
            bool hasSelector = false;
            foreach (var property in row.EnumerateObject())
            {
                switch (property.Name)
                {
                    case "field": case "topElement":
                        Require(ValidText(property.Value));
                        hasSelector |= !string.IsNullOrWhiteSpace(property.Value.GetString()); break;
                    case "isCustomField": case "isMultiple": _ = property.Value.GetBoolean(); break;
                    case "values": CheckStrings(property.Value); break;
                    case "type": case "operator": case "title": case "value": Require(ValidText(property.Value)); break;
                    case "join": Require(property.Value.GetString() is "and" or "or"); break;
                    case "bracket":
                        string? symbol = property.Value.GetString();
                        Require(symbol is "(" or ")");
                        brackets += symbol == "(" ? 1 : -1;
                        Require(brackets >= 0); break;
                    default: throw new InvalidDataException();
                }
            }
            Require(hasSelector);
        }
        Require(brackets == 0);
    }

    private static void CheckStrings(JsonElement value) =>
        Require(value.GetArrayLength() <= 256 && value.EnumerateArray().All(ValidText));

    private static bool ValidText(JsonElement value) => value.ValueKind == JsonValueKind.String &&
        value.GetString() is { Length: <= 4096 } text && !Regex.IsMatch(text, @"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]");
    private static bool ValidKey(JsonElement value) => ValidText(value) && value.GetString() is { Length: <= 128 } text &&
        !string.IsNullOrWhiteSpace(text) && text.IndexOfAny(['\n','\r','\t']) < 0;
    private static string Key(JsonElement value, string name)
    {
        var key = value.GetProperty(name);
        Require(ValidKey(key)); return key.GetString()!;
    }
    private static bool Id(JsonElement value) => value.ValueKind == JsonValueKind.String &&
        value.GetString() is { Length: > 0 and <= 20 } text && text[0] != '0' &&
        ulong.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out _);
    private static void ObjectType(JsonElement value) =>
        Require(Regex.IsMatch(Text(value, "objectType", 128), @"\A[A-Za-z_][A-Za-z0-9_.-]*\z"));
    private static string Text(JsonElement value, string name, int maxBytes)
    {
        string? text = value.GetProperty(name).GetString();
        Require(!string.IsNullOrEmpty(text) && Encoding.UTF8.GetByteCount(text) <= maxBytes);
        return text!;
    }
    private static void Keys(JsonElement value, params string[] allowed) =>
        Require(value.EnumerateObject().All(property => allowed.Contains(property.Name, StringComparer.Ordinal)));
    private static void Require(bool valid)
    {
        if (!valid) throw new InvalidDataException("Invalid custom field request");
    }
}
