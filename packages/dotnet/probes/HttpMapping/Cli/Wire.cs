using System.Text;
using System.Text.Json;
using System.Xml;
using System.Xml.Linq;

namespace BorisType.CliTransport;

internal static class Wire
{
    private static readonly XNamespace Soap = "http://schemas.xmlsoap.org/soap/envelope/";
    private static readonly XNamespace Datex = "http://www.datex-soft.com/soap/";
    private const string TypeKey = "@_VALUE-TYPE";

    internal static MemoryStream ToNative(JsonElement call)
    {
        var stream = new MemoryStream();
        using var writer = XmlWriter.Create(stream, new XmlWriterSettings { Encoding = new UTF8Encoding(false) });
        writer.WriteStartDocument();
        writer.WriteStartElement("soap", "Envelope", Soap.NamespaceName);
        writer.WriteAttributeString("xmlns", Datex.NamespaceName);
        writer.WriteStartElement("soap", "Body", Soap.NamespaceName);
        writer.WriteStartElement("CallMethod", Datex.NamespaceName);
        writer.WriteElementString("LibName", Datex.NamespaceName, RequiredText(call, "lib"));
        writer.WriteElementString("MethodName", Datex.NamespaceName, RequiredText(call, "method"));
        writer.WriteStartElement("ArgData", Datex.NamespaceName);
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
        writer.WriteStartElement(XmlConvert.VerifyNCName(name), Datex.NamespaceName);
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
        var root = XDocument.Load(reader, LoadOptions.PreserveWhitespace).Root;
        // HCM also returns an unqualified Fault as the entire body of a SOAP HTTP 500.
        if (allowStandaloneFault && root?.Name == "Fault" && !root.HasAttributes && root.Elements().Count() == 2 &&
            root.Element("faultcode") is { HasAttributes: false, HasElements: false } code &&
            root.Element("faultstring") is { HasAttributes: false, HasElements: false } reason)
            return new { fault = $"ERR: ({code.Value}) {reason.Value}" };
        if (root?.Name.LocalName != "Envelope") throw new InvalidDataException("Missing native envelope");
        var ns = root.Name.Namespace;
        if (ns != Soap && ns.NamespaceName.TrimEnd('/') != "http://www.w3.org/2003/05/soap-envelope")
            throw new InvalidDataException("Unexpected native envelope namespace");
        var body = root.Element(ns + "Body");
        if (body?.Element(ns + "Fault") is XElement fault)
        {
            string? Child(string key) => fault.Elements().SingleOrDefault(e => e.Name.LocalName == key)?.Value;
            return new { fault = $"ERR: ({Child("faultcode") ?? "UNKNOWN"}) {Child("faultstring") ?? "Unknown error"}" };
        }
        var result = body?.Descendants().FirstOrDefault(e => e.Name.LocalName == "ResultData")?
            .Elements().SingleOrDefault(e => e.Name.LocalName == "Result");
        return new { result = FromElement(result ?? throw new InvalidDataException("Missing native RPC result"), 0) };
    }

    private static Dictionary<string, object> FromElement(XElement element, int depth)
    {
        if (depth > 60) throw new InvalidDataException("RPC result nesting limit");
        var type = (string?)element.Attribute("VALUE-TYPE") ?? throw new InvalidDataException("Untyped native result");
        var value = new Dictionary<string, object> { [TypeKey] = type };
        if (type == "Array")
        {
            value["e"] = element.Elements().Select(e => e.Name.LocalName == "e" ? FromElement(e, depth + 1)
                : throw new InvalidDataException("Unexpected native array field")).ToArray();
        }
        else if (type == "Object")
        {
            foreach (var child in element.Elements())
                value.Add(child.Name.LocalName, FromElement(child, depth + 1));
        }
        else
        {
            if (element.HasElements) throw new InvalidDataException("Unexpected native scalar children");
            value["#text"] = element.Value;
        }
        return value;
    }
}
