using System.Buffers.Binary;
using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace BorisType.CliTransport;

// WebSoft extracts a ZIP before reading its descriptor. Only a newly constructed archive
// with checked relative paths and validated descriptor XML is passed to that extractor.
internal static class PackageArchive
{
    internal const long MaxBytes = 128L * 1024 * 1024;
    private const long MaxExpanded = 512L * 1024 * 1024;
    private const int XmlBytes = 32 * 1024 * 1024;
    private const int MaxEntries = 10000;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    // ZIP uses CP437 for names without the UTF-8 flag. ZipArchive gives the flag precedence.
    private static readonly Encoding LegacyZipNames = CodePagesEncodingProvider.Instance.GetEncoding(437)!;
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

        internal void CountExtractions(int copies, int entries, long expanded)
        {
            Entries += copies * entries;
            Expanded += copies * expanded;
            if (Entries > MaxEntries || Expanded > MaxExpanded) throw new InvalidDataException("Shared package extraction exceeds limit");
        }
    }

    private sealed record Part(string Id, string Type, string Url, string? Date = null, string? BaseUrl = null);
    private sealed record Payload(string Name, string? ObjectPackageId, JsonObject ObjectTypes);

    internal static void Prepare(Stream input, Stream output, JsonObject request)
    {
        var budget = new Budget();
        using var original = OpenZip(input, budget);
        var entries = Index(original, budget);
        using var normalized = new ZipArchive(output, ZipArchiveMode.Create, true, Utf8);
        var payloads = new Dictionary<string, Payload>(StringComparer.Ordinal);
        List<Part> parts;
        if (entries.Remove("desc.xml", out var description))
        {
            parts = DescriptorParts(ReadXml(description, true));
            foreach (var group in parts.GroupBy(p => p.Url, StringComparer.Ordinal))
            {
                if (!entries.Remove(group.Key, out var entry) || group.Key.EndsWith('/'))
                    throw new InvalidDataException("Package descriptor target is missing");
                var objects = group.Any(p => p.Type == "objects");
                var files = group.Any(p => p.Type != "objects");
                var index = payloads.Count.ToString(CultureInfo.InvariantCulture);
                var name = (objects ? "objects-" : "files-") + index;
                Payload payload;
                if (entry.FullName.EndsWith(".xml", StringComparison.OrdinalIgnoreCase))
                {
                    if (files) throw new InvalidDataException("File package target must be a ZIP");
                    payload = WritePayload(normalized, name, ReadXml(entry, false), null, budget);
                }
                else
                {
                    using var bytes = Read(entry, MaxBytes);
                    using var sub = OpenZip(bytes, budget);
                    long expanded = budget.Expanded;
                    var nested = Index(sub, budget);
                    if ((string?)request["operation"] == "import")
                    {
                        // Native extracts a selected file package for each descriptor referencing the same payload.
                        int selected = group.Count(p => (bool?)request["selectedPackages"]?[p.Id] == true &&
                            (p.Type == "objects" || (bool?)request["includeFiles"] == true));
                        if (selected > 1) budget.CountExtractions(selected - 1, nested.Count, budget.Expanded - expanded);
                    }
                    XElement? update = null;
                    if (objects)
                    {
                        if (!nested.Remove("update.xml", out var xml)) throw new InvalidDataException("Missing update.xml");
                        update = ReadXml(xml, false);
                    }
                    payload = WritePayload(normalized, name, update, nested, budget, requireZip: files);
                }
                payloads.Add(group.Key, payload);
            }
            // inspectPackageArchive validates all entries. Only descriptor targets belong in the reconstructed native ZIP.
            CopyEntries(entries, null, budget, allowNested: true);
        }
        else if (entries.Remove("update.xml", out var standalone))
        {
            var update = ReadXml(standalone, false);
            var payload = WritePayload(normalized, "objects-0", update, entries, budget, allowNested: true);
            parts = [new Part(payload.ObjectPackageId!, "objects", "update.xml")];
            payloads.Add("update.xml", payload);
        }
        else throw new InvalidDataException("Package descriptor or update.xml missing");

        var descriptor = new XElement("download_packages");
        var manifest = new JsonArray();
        foreach (var p in parts)
        {
            var payload = payloads[p.Url];
            if (p.Type == "objects" && p.Id != payload.ObjectPackageId)
                throw new InvalidDataException("Object package ID differs from its descriptor");
            var types = p.Type == "objects" ? payload.ObjectTypes : new JsonObject();
            var element = new XElement("download_package", new XElement("id", p.Id), new XElement("type", p.Type), new XElement("url", payload.Name));
            if (p.Date != null) element.Add(new XElement("package_date", p.Date));
            if (p.BaseUrl != null) element.Add(new XElement("base_url", p.BaseUrl));
            descriptor.Add(element);
            manifest.Add(new JsonObject { ["id"] = p.Id, ["type"] = p.Type, ["url"] = p.Url, ["objectCount"] = types.Count, ["objectTypes"] = types });
        }
        CheckSelection(request, manifest);
        WriteXml(normalized, "desc.xml", descriptor);
    }

    private static List<Part> DescriptorParts(XElement desc)
    {
        if (desc.Name != "download_packages" || !desc.HasElements) throw new InvalidDataException("Invalid package descriptor");
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var parts = new List<Part>();
        foreach (var p in desc.Elements())
        {
            if (p.Name != "download_package") throw new InvalidDataException("Unknown package descriptor entry");
            Only(p, "id", "type", "url", "package_date", "base_url");
            var type = Scalar(p, "type");
            if (type is not ("objects" or "web" or "courses" or "custom_file")) throw new InvalidDataException("Unknown package type");
            var id = Scalar(p, "id");
            if (id.Length > 256 || !ids.Add(id) || ids.Count > MaxEntries) throw new InvalidDataException("Invalid or repeated package ID");
            string? baseUrl = null;
            if (type == "custom_file")
            {
                baseUrl = Scalar(p, "base_url");
                const string prefix = "x-local://custom/";
                if (!baseUrl.StartsWith(prefix, StringComparison.Ordinal)) throw new InvalidDataException("Invalid custom file destination");
                if (baseUrl.Length > prefix.Length) CheckPath(baseUrl[prefix.Length..].TrimEnd('/'));
            }
            parts.Add(new Part(id, type, Scalar(p, "url"), p.Element("package_date")?.Value, baseUrl));
        }
        return parts;
    }

    private static Payload WritePayload(ZipArchive target, string name, XElement? update, Dictionary<string,ZipArchiveEntry>? entries,
        Budget budget, bool requireZip = false, bool allowNested = false)
    {
        string? id = null;
        var types = new JsonObject();
        if (update != null)
        {
            if (update.Name != "data") throw new InvalidDataException("Invalid object package root");
            id = Scalar(update.Elements("basic").Single(), "id");
            if (id.Length > 256) throw new InvalidDataException("Invalid object package ID");
            types = ReadObjectTypes(update, budget);
        }
        if (requireZip || entries is { Count: > 0 })
        {
            name += ".zip";
            using var part = target.CreateEntry(name, CompressionLevel.NoCompression).Open();
            using var bundle = new ZipArchive(part, ZipArchiveMode.Create, true, Utf8);
            if (update != null) WriteXml(bundle, "update.xml", update);
            CopyEntries(entries!, bundle, budget, allowNested);
        }
        else
        {
            name += ".xml";
            WriteXml(target, name, update!);
        }
        return new Payload(name, id, types);
    }

    private static JsonObject ReadObjectTypes(XElement update, Budget budget)
    {
        var types = new JsonObject();
        var sections = new HashSet<XName>();
        foreach (var section in update.Elements())
        {
            if (section.Name.Namespace != XNamespace.None || !sections.Add(section.Name)) throw new InvalidDataException("Invalid or repeated object package section");
            var name = section.Name.LocalName;
            if (name is "basic" or "custom_templates" or "access_roles" or "lists") continue;
            if (name != "deleted_objects" && !Regex.IsMatch(name, @"\A[a-z][a-z0-9_]*s\z"))
                throw new InvalidDataException("Invalid object catalog");
            foreach (var obj in section.Elements())
            {
                if (name == "deleted_objects" ? obj.Name != "object" : obj.Name != name[..^1])
                    throw new InvalidDataException("Object does not match its catalog");
                string number = Scalar(obj, "id");
                var hex = number.StartsWith("0x", StringComparison.OrdinalIgnoreCase);
                if (!ulong.TryParse(hex ? number.AsSpan(2) : number, hex ? NumberStyles.AllowHexSpecifier : NumberStyles.None, CultureInfo.InvariantCulture, out var exact) || exact == 0)
                    throw new InvalidDataException("Invalid object ID");
                var key = exact.ToString(CultureInfo.InvariantCulture);
                if (!budget.ObjectIds.Add(key) || budget.ObjectIds.Count > MaxEntries) throw new InvalidDataException("Repeated object ID or object limit exceeded");
                if (name != "deleted_objects") types[key] = obj.Name.LocalName;
            }
        }
        return types;
    }

    internal static void CheckSelection(JsonObject request, JsonArray manifest)
    {
        if (!JsonNode.DeepEquals(request["manifest"], manifest)) throw new InvalidDataException("Manifest differs from verified archive");
        var parts = manifest.Select(p => (string)p!["id"]!).ToHashSet(StringComparer.Ordinal);
        var selected = Keys(request, "selectedPackages", parts);
        var selectable = manifest.OfType<JsonObject>().Where(p => selected.Contains((string)p["id"]!))
            .SelectMany(p => p["objectTypes"]!.AsObject().Select(k => k.Key)).ToHashSet(StringComparer.Ordinal);
        var chosen = Keys(request, "selectedObjects", selectable);
        if ((string?)request["operation"] == "import" && (selected.Count == 0 || chosen.Count == 0 &&
            !IncludesExtras(request))) throw new InvalidDataException("No package objects or extras selected");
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
        if (bytes.Length > MaxBytes) throw new InvalidDataException("Package ZIP size exceeds limit");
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
        return new ZipArchive(bytes, ZipArchiveMode.Read, true, LegacyZipNames);
    }

    private static Dictionary<string,ZipArchiveEntry> Index(ZipArchive zip, Budget budget)
    {
        if (zip.Entries.Count > MaxEntries - budget.Entries) throw new InvalidDataException("ZIP entry count exceeds limit");
        budget.Entries += zip.Entries.Count;
        var names = new Dictionary<string,bool>(StringComparer.OrdinalIgnoreCase);
        var entries = new Dictionary<string,ZipArchiveEntry>(StringComparer.Ordinal);
        foreach (var entry in zip.Entries)
        {
            string name = entry.FullName;
            bool directory = name.EndsWith('/');
            var path = directory ? name[..^1] : name;
            CheckPath(path);
            var mode = (entry.ExternalAttributes >> 16) & 0xf000;
            if (!names.TryAdd(path, directory) || entry.IsEncrypted || (entry.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0 ||
                (directory ? mode is not (0 or 0x4000) || entry.Length != 0 : mode is not (0 or 0x8000) || (entry.ExternalAttributes & (int)FileAttributes.Directory) != 0))
                throw new InvalidDataException("Ambiguous or unsupported ZIP entry");
            if (entry.Length > MaxExpanded - budget.Expanded) throw new InvalidDataException("Package entry size exceeds limit");
            budget.Expanded += entry.Length;
            entries.Add(name, entry);
        }
        foreach (var path in names.Keys)
        {
            for (int i = path.IndexOf('/'); i >= 0; i = path.IndexOf('/', i + 1))
                if (names.TryGetValue(path[..i], out bool directory) && !directory) throw new InvalidDataException("Overlapping package paths");
        }
        return entries;
    }

    private static void CheckPath(string path)
    {
        if (path.Length is 0 or > 2048 || path.Any(c => char.IsControl(c) || "\\:%?#<>\"|*".Contains(c)))
            throw new InvalidDataException("Invalid relative package path");
        foreach (var segment in path.Split('/'))
            if (segment.Length is 0 or > 255 || segment.EndsWith('.') || segment.EndsWith(' ') ||
                Regex.IsMatch(segment.Split('.')[0].TrimEnd(), @"\A(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
                throw new InvalidDataException("Invalid package path segment");
    }

    private static void CopyEntries(Dictionary<string,ZipArchiveEntry> entries, ZipArchive? target, Budget budget, bool allowNested)
    {
        foreach (var (name, entry) in entries)
        {
            // Re-create entries with checked names. Supplemental entries have no output destination.
            var copy = target?.CreateEntry(name, CompressionLevel.Fastest);
            using var output = copy?.Open();
            if (name.EndsWith(".xml", StringComparison.OrdinalIgnoreCase))
            {
                using var bytes = Read(entry, XmlBytes);
                ValidateXml(bytes, descriptor: target == null);
                bytes.Position = 0;
                if (output != null) bytes.CopyTo(output);
            }
            else if (name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase) || HasZipSignature(entry))
            {
                if (!allowNested) throw new InvalidDataException("Package ZIP depth exceeds limit");
                using var bytes = Read(entry, MaxBytes);
                using (var nested = OpenZip(bytes, budget)) CopyEntries(Index(nested, budget), null, budget, allowNested: false);
                bytes.Position = 0;
                if (output != null) bytes.CopyTo(output);
            }
            else CopyChecked(entry, MaxExpanded, output ?? Stream.Null);
        }
    }

    private static bool HasZipSignature(ZipArchiveEntry entry)
    {
        if (entry.Length < 4) return false;
        using var input = entry.Open();
        Span<byte> prefix = stackalloc byte[4];
        return input.ReadAtLeast(prefix, prefix.Length, throwOnEndOfStream: false) == prefix.Length &&
               BinaryPrimitives.ReadUInt32LittleEndian(prefix) is 0x04034b50 or 0x06054b50;
    }

    private static void CopyChecked(ZipArchiveEntry entry, long max, Stream destination)
    {
        if (entry.Length > max) throw new InvalidDataException("Package entry size exceeds limit");
        using var src = entry.Open();
        byte[] buffer = new byte[32768];
        long size = 0;
        uint crc = uint.MaxValue;
        int n;
        while ((n = src.Read(buffer)) != 0)
        {
            size += n;
            if (size > entry.Length) throw new InvalidDataException("Package entry expanded beyond its declared size");
            for (int i = 0; i < n; i++) crc = CrcTable[(crc ^ buffer[i]) & 255] ^ (crc >> 8);
            destination.Write(buffer, 0, n);
        }
        if (size != entry.Length || ~crc != entry.Crc32) throw new InvalidDataException("Package entry length or CRC differs from ZIP metadata");
    }

    private static MemoryStream Read(ZipArchiveEntry entry, long max)
    {
        var bytes = new MemoryStream();
        CopyChecked(entry, max, bytes);
        bytes.Position = 0;
        return bytes;
    }

    private static XElement ReadXml(ZipArchiveEntry entry, bool descriptor)
    {
        using var data = Read(entry, XmlBytes);
        ValidateXml(data, descriptor);
        data.Position = 0;
        using var reader = XmlReader.Create(data, XmlSettings());
        return XElement.Load(reader, LoadOptions.PreserveWhitespace);
    }

    private static XmlReaderSettings XmlSettings() => new() { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = XmlBytes };

    private static void ValidateXml(Stream data, bool descriptor)
    {
        using var reader = XmlReader.Create(data, XmlSettings());
        int nodes = 0;
        while (reader.Read())
        {
            if (reader.NodeType == XmlNodeType.ProcessingInstruction) throw new InvalidDataException("Package XML instructions are not accepted");
            if (reader.NodeType != XmlNodeType.Element) continue;
            if (++nodes > 250000 || reader.Depth >= 64) throw new InvalidDataException("Unsupported package XML structure");
            if (!reader.HasAttributes) continue;
            bool formAllowed = descriptor && reader.Depth == 0 && reader.Name == "download_packages";
            while (reader.MoveToNextAttribute())
                if ((reader.LocalName.Equals("FORM", StringComparison.OrdinalIgnoreCase) || reader.LocalName.Equals("SPXML-FORM", StringComparison.OrdinalIgnoreCase)) &&
                    !(formAllowed && reader.Name == "SPXML-FORM" && reader.Value == DescriptorForm))
                    throw new InvalidDataException("Unexpected package XML form override");
            reader.MoveToElement();
        }
    }

    private static void Only(XElement element, params string[] fields)
    {
        var seen = new HashSet<string>();
        foreach (var child in element.Elements())
            if (child.Name.Namespace != XNamespace.None || !fields.Contains(child.Name.LocalName) || !seen.Add(child.Name.LocalName) || child.HasElements)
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
