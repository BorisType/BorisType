using System.Buffers.Binary;
using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace BorisType.CliTransport;

// WebSoft extracts a ZIP before reading its descriptor. Only a newly constructed archive
// with component-generated entry names and checked XML is passed to that extractor.
internal static class PackageArchive
{
    internal const long MaxBytes = 128L * 1024 * 1024;
    private const int XmlBytes = 32 * 1024 * 1024;
    private const int MaxEntries = 10000;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private const string DescriptorForm = "x-local://wtv/wtv_form_download_packages.xmd";

    private static readonly uint[] CrcTable = Enumerable.Range(0, 256).Select(i =>
    {
        uint crc = (uint)i;
        for (var bit = 0; bit < 8; bit++) crc = (crc >> 1) ^ ((crc & 1) == 0 ? 0u : 0xedb88320u);
        return crc;
    }).ToArray();

    private sealed class Budget
    {
        internal int Entries;
        internal long Expanded;
        internal HashSet<string> ObjectIds = new(StringComparer.Ordinal);
    }

    internal static void Prepare(Stream input, Stream output, IReadOnlyDictionary<string,string> forms, JsonObject request)
    {
        var budget = new Budget();
        using var original = OpenZip(input, budget);
        var entries = Index(original, budget);
        var descriptor = new XElement("download_packages");
        var manifest = new JsonArray();
        var parts = new HashSet<string>(StringComparer.Ordinal);
        using var normalized = new ZipArchive(output, ZipArchiveMode.Create, true, Utf8);

        void Add(string id, XElement update, string url, string? date)
        {
            if (!Regex.IsMatch(id, @"\A[A-Za-z0-9_-]{1,256}\z") || !parts.Add(id)) throw new InvalidDataException("Duplicate or invalid package ID");
            if (update.Name != "data") throw new InvalidDataException("Invalid object package root");
            var basic = update.Elements("basic").Single();
            Only(basic, "id", "server_version", "create_date");
            if (Scalar(basic, "id") != id) throw new InvalidDataException("Object package ID differs from its descriptor");
            var types = new JsonObject();
            var sections = new HashSet<XName>();
            foreach (var section in update.Elements())
            {
                if (!sections.Add(section.Name)) throw new InvalidDataException("Repeated object package section");
                if (section.Name == "basic") continue;
                var name = section.Name.LocalName;
                if (!name.EndsWith('s') || !forms.ContainsKey(name[..^1])) throw new InvalidDataException("Direct import requires a deployment-approved object type: " + name);
                foreach (var obj in section.Elements())
                {
                    if (obj.Name.LocalName + "s" != name) throw new InvalidDataException("Object does not match its catalog");
                    string number = Scalar(obj, "id");
                    var hex = number.StartsWith("0x", StringComparison.OrdinalIgnoreCase);
                    if (!ulong.TryParse(hex ? number.AsSpan(2) : number, hex ? NumberStyles.AllowHexSpecifier : NumberStyles.None, CultureInfo.InvariantCulture, out var exact) || exact == 0)
                        throw new InvalidDataException("Invalid object ID");
                    var key = exact.ToString(CultureInfo.InvariantCulture);
                    if (!budget.ObjectIds.Add(key) || budget.ObjectIds.Count > MaxEntries) throw new InvalidDataException("Repeated object ID or object limit exceeded");
                    types[key] = obj.Name.LocalName;
                }
            }
            var generated = "objects-" + manifest.Count.ToString(CultureInfo.InvariantCulture) + ".xml";
            var part = new XElement("download_package", new XElement("id", id), new XElement("type", "objects"), new XElement("url", generated));
            if (date != null) part.Add(new XElement("package_date", date));
            descriptor.Add(part);
            manifest.Add(new JsonObject { ["id"] = id, ["type"] = "objects", ["url"] = url, ["objectCount"] = types.Count, ["objectTypes"] = types });
            WriteXml(normalized, generated, update);
        }

        if (entries.Remove("desc.xml", out var description))
        {
            var desc = ReadXml(description, budget, true);
            if (desc.Name != "download_packages" || !desc.HasElements) throw new InvalidDataException("Invalid package descriptor");
            foreach (var p in desc.Elements())
            {
                if (p.Name != "download_package") throw new InvalidDataException("Unknown package descriptor entry");
                Only(p, "id", "type", "url", "package_date");
                if (Scalar(p, "type") != "objects") throw new InvalidDataException("Direct package inspection and import support object data archives");
                var url = Scalar(p, "url");
                if (!entries.Remove(url, out var entry)) throw new InvalidDataException("Package entry missing or repeated");
                XElement update;
                if (url.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                {
                    using var bytes = Read(entry, budget, MaxBytes);
                    using var sub = OpenZip(bytes, budget);
                    var nested = Index(sub, budget);
                    if (nested.Count != 1 || !nested.TryGetValue("update.xml", out var xml)) throw new InvalidDataException("Unexpected files in object package");
                    update = ReadXml(xml, budget, false);
                }
                else update = ReadXml(entry, budget, false);
                Add(Scalar(p, "id"), update, url, p.Element("package_date") is null ? null : Scalar(p, "package_date"));
            }
        }
        else if (entries.Remove("update.xml", out var standalone))
        {
            var update = ReadXml(standalone, budget, false);
            Add(Scalar(update.Elements("basic").Single(), "id"), update, "update.xml", null);
        }
        else throw new InvalidDataException("Package descriptor or update.xml missing");
        if (entries.Count != 0) throw new InvalidDataException("Unexpected files in object package");
        CheckSelection(request, manifest, false);
        WriteXml(normalized, "desc.xml", descriptor);
    }

    internal static void CheckSelection(JsonObject request, JsonArray manifest, bool approved)
    {
        if (!JsonNode.DeepEquals(request["manifest"], manifest)) throw new InvalidDataException("Manifest differs from verified archive");
        var parts = manifest.Select(p => (string)p!["id"]!).ToHashSet(StringComparer.Ordinal);
        var selected = Keys(request, "selectedPackages", parts);
        var selectable = manifest.OfType<JsonObject>().Where(p => selected.Contains((string)p["id"]!))
            .SelectMany(p => p["objectTypes"]!.AsObject().Select(k => k.Key)).ToHashSet(StringComparer.Ordinal);
        var chosen = Keys(request, "selectedObjects", selectable);
        if ((string?)request["operation"] == "import" && (selected.Count == 0 || chosen.Count == 0 &&
            !(approved && IncludesExtras(request)))) throw new InvalidDataException("No package objects or extras selected");
        // Use server-verified metadata for the native comparison and selection.
        request["manifest"] = manifest.DeepClone();
    }

    private static bool IncludesExtras(JsonObject request)
    {
        return new[] { "includeFiles", "includeCustomTemplates", "includeAccessRoles", "includeDeletions", "includeLists" }
            .Any(key => request[key]?.ToJsonString() == "true");
    }

    private static HashSet<string> Keys(JsonObject request, string name, HashSet<string> allowed)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        var choices = request[name] as JsonObject ?? throw new InvalidDataException("Expected package selection map");
        foreach (var (key, v) in choices)
            if (v?.ToJsonString() != "true" || !allowed.Contains(key) || !set.Add(key)) throw new InvalidDataException("Invalid package selection");
        return set;
    }

    private static ZipArchive OpenZip(Stream bytes, Budget budget)
    {
        // ZipArchive.Entries materializes the whole central directory. Count real records before requesting that collection.
        int tailSize = (int)Math.Min(bytes.Length, 22 + ushort.MaxValue);
        bytes.Position = bytes.Length - tailSize;
        var tail = new byte[tailSize];
        bytes.ReadExactly(tail);
        int end = tail.AsSpan().LastIndexOf(new byte[] { 0x50, 0x4b, 0x05, 0x06 });
        if (end < 0 || end + 22 > tail.Length) throw new InvalidDataException("ZIP directory missing");
        var eocd = tail.AsSpan(end);
        if (22 + BinaryPrimitives.ReadUInt16LittleEndian(eocd[20..]) != eocd.Length ||
            BinaryPrimitives.ReadUInt32LittleEndian(eocd[4..]) != 0)
            throw new InvalidDataException("Multi-disk or ambiguous ZIP directory");
        int count = BinaryPrimitives.ReadUInt16LittleEndian(eocd[10..]);
        if (count > MaxEntries - budget.Entries || BinaryPrimitives.ReadUInt16LittleEndian(eocd[8..]) != count)
            throw new InvalidDataException("ZIP entry count exceeds limit");
        long directory = BinaryPrimitives.ReadUInt32LittleEndian(eocd[16..]);
        long directoryEnd = bytes.Length - eocd.Length;
        if (directory + BinaryPrimitives.ReadUInt32LittleEndian(eocd[12..]) != directoryEnd)
            throw new InvalidDataException("Unsupported ZIP directory extent");
        Span<byte> header = stackalloc byte[46];
        bytes.Position = directory;
        for (int i = 0; i < count; i++)
        {
            if (bytes.Position + header.Length > directoryEnd) throw new InvalidDataException("Truncated ZIP directory");
            bytes.ReadExactly(header);
            if (BinaryPrimitives.ReadUInt32LittleEndian(header) != 0x02014b50) throw new InvalidDataException("Invalid ZIP central record");
            bytes.Position += BinaryPrimitives.ReadUInt16LittleEndian(header[28..]) + BinaryPrimitives.ReadUInt16LittleEndian(header[30..]) +
                              BinaryPrimitives.ReadUInt16LittleEndian(header[32..]);
        }
        if (bytes.Position != directoryEnd) throw new InvalidDataException("ZIP record count mismatch");
        bytes.Position = 0;
        return new ZipArchive(bytes, ZipArchiveMode.Read, true, Utf8);
    }

    private static Dictionary<string,ZipArchiveEntry> Index(ZipArchive zip, Budget budget)
    {
        if (zip.Entries.Count > MaxEntries - budget.Entries) throw new InvalidDataException("ZIP entry count exceeds limit");
        budget.Entries += zip.Entries.Count;
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var entries = new Dictionary<string,ZipArchiveEntry>(StringComparer.Ordinal);
        foreach (var entry in zip.Entries)
        {
            // These names only index compressed input; no client name becomes an output path.
            var name = entry.FullName;
            if (name.Length > 2048 || !Regex.IsMatch(name, @"\A[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:xml|zip)\z", RegexOptions.IgnoreCase) || !names.Add(name))
                throw new InvalidDataException("Unsupported or ambiguous object package entry name");
            var mode = (entry.ExternalAttributes >> 16) & 0xf000;
            if (entry.IsEncrypted || mode is not (0 or 0x8000) || (entry.ExternalAttributes & ((int)FileAttributes.Directory | (int)FileAttributes.ReparsePoint)) != 0)
                throw new InvalidDataException("Package entry is not a regular file");
            entries.Add(name, entry);
        }
        return entries;
    }

    private static MemoryStream Read(ZipArchiveEntry entry, Budget budget, long max)
    {
        if (entry.Length < 1 || entry.Length > max || budget.Expanded + entry.Length > 512L * 1024 * 1024) throw new InvalidDataException("Package entry size exceeds limit");
        var dst = new MemoryStream((int)entry.Length);
        using var src = entry.Open();
        byte[] buffer = new byte[32768];
        uint crc = uint.MaxValue;
        int n;
        while ((n = src.Read(buffer)) != 0)
        {
            if (dst.Length + n > entry.Length) throw new InvalidDataException("Package entry expanded beyond its declared size");
            for (int i = 0; i < n; i++) crc = CrcTable[(crc ^ buffer[i]) & 255] ^ (crc >> 8);
            dst.Write(buffer, 0, n);
        }
        if (dst.Length != entry.Length || ~crc != entry.Crc32) throw new InvalidDataException("Package entry length or CRC differs from ZIP metadata");
        budget.Expanded += dst.Length;
        dst.Position = 0;
        return dst;
    }

    private static XElement ReadXml(ZipArchiveEntry entry, Budget budget, bool descriptor)
    {
        using var data = Read(entry, budget, XmlBytes);
        var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = XmlBytes };
        // Validate limits and form overrides before allocating an element tree.
        using (var reader = XmlReader.Create(data, settings))
        {
            int nodes = 0;
            while (reader.Read())
            {
                if (reader.NodeType == XmlNodeType.ProcessingInstruction) throw new InvalidDataException("Package XML instructions are not accepted");
                if (reader.NodeType != XmlNodeType.Element) continue;
                if (++nodes > 250000 || reader.Depth >= 64 || reader.NamespaceURI.Length != 0) throw new InvalidDataException("Unsupported package XML structure");
                if (reader.HasAttributes && !(descriptor && reader.Depth == 0 && reader.Name == "download_packages" && reader.AttributeCount == 1 && reader.GetAttribute("SPXML-FORM") == DescriptorForm))
                    throw new InvalidDataException("Unexpected attribute on package XML");
            }
        }
        data.Position = 0;
        using var checkedReader = XmlReader.Create(data, settings);
        return XElement.Load(checkedReader, LoadOptions.PreserveWhitespace);
    }

    private static void Only(XElement element, params string[] fields)
    {
        var seen = new HashSet<string>();
        foreach (var child in element.Elements())
            if (!fields.Contains(child.Name.LocalName) || !seen.Add(child.Name.LocalName) || child.HasElements)
                throw new InvalidDataException("Unsupported or repeated package metadata");
    }

    private static string Scalar(XElement parent, string name)
    {
        var field = parent.Elements(name).Single();
        if (field.HasElements || string.IsNullOrWhiteSpace(field.Value)) throw new InvalidDataException("Expected package field " + name);
        return field.Value.Trim();
    }

    private static void WriteXml(ZipArchive zip, string name, XElement element)
    {
        using var stream = zip.CreateEntry(name, CompressionLevel.Fastest).Open();
        using var writer = XmlWriter.Create(stream, new XmlWriterSettings { Encoding = Utf8, CheckCharacters = true });
        element.Save(writer);
    }
}
