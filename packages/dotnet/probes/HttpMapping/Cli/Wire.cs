using System.Text;
using System.Text.Json;
using System.Xml;

namespace BorisType.CliTransport;

internal static class Wire
{
    private const string Soap = "http://schemas.xmlsoap.org/soap/envelope/";
    private const string Datex = "http://www.datex-soft.com/soap/";
    private const string TypeKey = "@_VALUE-TYPE";

    internal static MemoryStream ToNative(JsonElement call)
    {
        var stream = new MemoryStream();
        using var writer = XmlWriter.Create(stream, new XmlWriterSettings { Encoding = new UTF8Encoding(false) });
        writer.WriteStartDocument();
        writer.WriteStartElement("soap", "Envelope", Soap);
        writer.WriteAttributeString("xmlns", Datex);
        writer.WriteStartElement("soap", "Body", Soap);
        writer.WriteStartElement("CallMethod", Datex);
        writer.WriteElementString("LibName", Datex, RequiredText(call, "lib"));
        writer.WriteElementString("MethodName", Datex, RequiredText(call, "method"));
        writer.WriteStartElement("ArgData", Datex);
        int index = 0;
        foreach (var arg in call.GetProperty("args").EnumerateArray()) WriteElement(writer, $"arg-{index++}", arg);
        // SP-XML returns HTTP 500 for <ArgData/> on a zero-argument method.
        writer.WriteFullEndElement();
        writer.WriteEndDocument();
        writer.Flush();
        stream.Position = 0;
        return stream;
    }

    private static string RequiredText(JsonElement element, string name) =>
        element.GetProperty(name).GetString() ?? throw new InvalidDataException("Expected string");

    private static void WriteElement(XmlWriter writer, string name, JsonElement value)
    {
        var type = RequiredText(value, TypeKey);
        writer.WriteStartElement(XmlConvert.VerifyNCName(name), Datex);
        writer.WriteAttributeString("VALUE-TYPE", type);
        switch (type)
        {
            case "Object":
                foreach (var field in value.EnumerateObject())
                    if (field.Name != TypeKey) WriteElement(writer, field.Name, field.Value);
                break;
            case "Array":
                if (value.TryGetProperty("e", out var items))
                    foreach (var item in items.EnumerateArray()) WriteElement(writer, "e", item);
                break;
            case "string": case "real": case "integer": case "bool":
                WriteText(writer, RequiredText(value, "#text"));
                break;
            case "null": case "undefined": break;
            default: throw new InvalidDataException("Unsupported RPC value");
        }
        writer.WriteFullEndElement();
    }

    // SP-XML trims literal whitespace. Preserve it with numeric XML references.
    private static void WriteText(XmlWriter writer, string text)
    {
        int start = 0;
        for (int i = 0; i < text.Length; i++)
        {
            if (text[i] is not (' ' or '\t' or '\r' or '\n')) continue;
            if (i > start) writer.WriteString(text[start..i]);
            writer.WriteCharEntity(text[i]);
            start = i + 1;
        }
        if (start < text.Length) writer.WriteString(text[start..]);
    }

    internal static object FromNative(Stream stream, bool allowStandaloneFault)
    {
        using var reader = XmlReader.Create(stream, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null });
        // XmlDocument preserves the spelling of object field names, including aliases for the same namespace.
        var document = new XmlDocument { PreserveWhitespace = true, XmlResolver = null };
        document.Load(reader);
        var root = document.DocumentElement;
        // HCM also returns an unqualified Fault as the entire body of a SOAP HTTP 500.
        if (allowStandaloneFault && root is { Name: "Fault", NamespaceURI: "", HasAttributes: false } &&
            root.ChildNodes.OfType<XmlElement>().Count() == 2 &&
            root["faultcode", ""] is { HasAttributes: false } code && !code.ChildNodes.OfType<XmlElement>().Any() &&
            root["faultstring", ""] is { HasAttributes: false } reason && !reason.ChildNodes.OfType<XmlElement>().Any())
            return new { fault = $"ERR: ({code.InnerText}) {reason.InnerText}" };
        if (root?.LocalName != "Envelope") throw new InvalidDataException("Missing native envelope");
        var ns = root.NamespaceURI;
        if (ns != Soap && ns.TrimEnd('/') != "http://www.w3.org/2003/05/soap-envelope")
            throw new InvalidDataException("Unexpected native envelope namespace");
        var body = root["Body", ns];
        if (body?["Fault", ns] is XmlElement fault)
        {
            string? Child(string key) => fault.ChildNodes.OfType<XmlElement>().SingleOrDefault(e => e.LocalName == key)?.InnerText;
            return new { fault = $"ERR: ({Child("faultcode") ?? "UNKNOWN"}) {Child("faultstring") ?? "Unknown error"}" };
        }
        var resultData = body?.GetElementsByTagName("ResultData", "*").OfType<XmlElement>().FirstOrDefault();
        var result = resultData?.ChildNodes.OfType<XmlElement>().SingleOrDefault(e => e.LocalName == "Result");
        return new { result = FromElement(result ?? throw new InvalidDataException("Missing native RPC result"), 0) };
    }

    private static Dictionary<string, object> FromElement(XmlElement element, int depth)
    {
        if (depth > 60) throw new InvalidDataException("RPC result nesting limit");
        var type = element.GetAttributeNode("VALUE-TYPE")?.Value ?? throw new InvalidDataException("Untyped native result");
        var value = new Dictionary<string, object> { [TypeKey] = type };
        var children = element.ChildNodes.OfType<XmlElement>();
        if (type == "Array")
        {
            value["e"] = children.Select(e => e.LocalName == "e" ? FromElement(e, depth + 1)
                : throw new InvalidDataException("Unexpected native array field")).ToArray();
        }
        else if (type == "Object")
        {
            foreach (var child in children)
                value.Add(child.Name, FromElement(child, depth + 1));
        }
        else
        {
            if (children.Any()) throw new InvalidDataException("Unexpected native scalar children");
            value["#text"] = element.InnerText;
        }
        return value;
    }
}
