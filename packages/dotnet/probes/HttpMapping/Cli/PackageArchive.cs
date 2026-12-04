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

    internal static void Prepare(Stream input, Stream output, JsonObject request)
    {
        var budget = new Budget();
        using var original = OpenZip(input, budget);
        var entries = Index(original, budget);
        var descriptor = new XElement("download_packages");
        var manifest = new JsonArray();
        var parts = new HashSet<string>(StringComparer.Ordinal);
        using var normalized = new ZipArchive(output, ZipArchiveMode.Create, true, Utf8);

        void AddPart(string id, string type, string url, string generated, JsonObject types, string? date, string? baseUrl)
        {
            if (id.Contains('/') || !parts.Add(id)) throw new InvalidDataException("Duplicate or invalid package ID");
            CheckPath(id);
            var part = new XElement("download_package", new XElement("id", id), new XElement("type", type), new XElement("url", generated));
            if (date != null) part.Add(new XElement("package_date", date));
            if (baseUrl != null) part.Add(new XElement("base_url", baseUrl));
            descriptor.Add(part);
            manifest.Add(new JsonObject { ["id"] = id, ["type"] = type, ["url"] = url, ["objectCount"] = types.Count, ["objectTypes"] = types });
        }

        void AddObjects(string? expectedId, XElement update, string url, string? date, Dictionary<string,ZipArchiveEntry>? attachments)
        {
            if (update.Name != "data") throw new InvalidDataException("Invalid object package root");
            var id = Scalar(update.Elements("basic").Single(), "id");
            if (expectedId != null && id != expectedId) throw new InvalidDataException("Object package ID differs from its descriptor");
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
            string generated = "objects-" + manifest.Count.ToString(CultureInfo.InvariantCulture);
            if (attachments is { Count: > 0 })
            {
                generated += ".zip";
                using var part = normalized.CreateEntry(generated, CompressionLevel.NoCompression).Open();
                using var bundle = new ZipArchive(part, ZipArchiveMode.Create, true, Utf8);
                WriteXml(bundle, "update.xml", update);
                CopyEntries(attachments, bundle, budget);
            }
            else
            {
                generated += ".xml";
                WriteXml(normalized, generated, update);
            }
            AddPart(id, "objects", url, generated, types, date, null);
        }

        if (entries.Remove("desc.xml", out var description))
        {
            var desc = ReadXml(description, budget, true);
            if (desc.Name != "download_packages" || !desc.HasElements) throw new InvalidDataException("Invalid package descriptor");
            foreach (var p in desc.Elements())
            {
                if (p.Name != "download_package") throw new InvalidDataException("Unknown package descriptor entry");
                Only(p, "id", "type", "url", "package_date", "base_url");
                var type = Scalar(p, "type");
                var id = Scalar(p, "id");
                var url = Scalar(p, "url");
                var date = p.Element("package_date")?.Value;
                if (!entries.Remove(url, out var entry)) throw new InvalidDataException("Package entry missing or repeated");
                if (type == "objects" && url.EndsWith(".xml", StringComparison.OrdinalIgnoreCase))
                {
                    AddObjects(id, ReadXml(entry, budget, false), url, date, null);
                    continue;
                }
                using var bytes = Read(entry, budget, MaxBytes);
                using var sub = OpenZip(bytes, budget);
                var nested = Index(sub, budget);
                if (type == "objects")
                {
                    if (!nested.Remove("update.xml", out var xml)) throw new InvalidDataException("Missing update.xml");
                    AddObjects(id, ReadXml(xml, budget, false), url, date, nested);
                }
                else
                {
                    if (type is not ("web" or "courses" or "custom_file")) throw new InvalidDataException("Unknown package type");
                    string? baseUrl = null;
                    if (type == "custom_file")
                    {
                        baseUrl = Scalar(p, "base_url");
                        const string prefix = "x-local://custom/";
                        if (!baseUrl.StartsWith(prefix, StringComparison.Ordinal)) throw new InvalidDataException("Invalid custom file destination");
                        if (baseUrl.Length > prefix.Length) CheckPath(baseUrl[prefix.Length..].TrimEnd('/'));
                    }
                    string generated = "files-" + manifest.Count.ToString(CultureInfo.InvariantCulture) + ".zip";
                    using var part = normalized.CreateEntry(generated, CompressionLevel.NoCompression).Open();
                    using var bundle = new ZipArchive(part, ZipArchiveMode.Create, true, Utf8);
                    CopyEntries(nested, bundle, budget);
                    AddPart(id, type, url, generated, new JsonObject(), date, baseUrl);
                }
            }
            if (entries.Keys.Any(name => !name.EndsWith('/'))) throw new InvalidDataException("Unexpected file outside the described packages");
        }
        else if (entries.Remove("update.xml", out var standalone))
            AddObjects(null, ReadXml(standalone, budget, false), "update.xml", null, entries);
        else throw new InvalidDataException("Package descriptor or update.xml missing");
        CheckSelection(request, manifest);
        WriteXml(normalized, "desc.xml", descriptor);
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

    private static void CopyEntries(Dictionary<string,ZipArchiveEntry> entries, ZipArchive target, Budget budget)
    {
        foreach (var (name, entry) in entries)
        {
            // Re-create each entry with its checked name so native extraction sees the same name we verified.
            var copy = target.CreateEntry(name, CompressionLevel.Fastest);
            if (name.EndsWith('/')) continue;
            using var output = copy.Open();
            if (name.EndsWith(".xml", StringComparison.OrdinalIgnoreCase))
            {
                using var bytes = Read(entry, budget, XmlBytes);
                ValidateXml(bytes, descriptor: false);
                bytes.Position = 0;
                bytes.CopyTo(output);
            }
            else CopyChecked(entry, budget, 512L * 1024 * 1024, output);
        }
    }

    private static void CopyChecked(ZipArchiveEntry entry, Budget budget, long max, Stream destination)
    {
        if (entry.Length > max || budget.Expanded + entry.Length > 512L * 1024 * 1024) throw new InvalidDataException("Package entry size exceeds limit");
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
        budget.Expanded += size;
    }

    private static MemoryStream Read(ZipArchiveEntry entry, Budget budget, long max)
    {
        var bytes = new MemoryStream();
        CopyChecked(entry, budget, max, bytes);
        bytes.Position = 0;
        return bytes;
    }

    private static XElement ReadXml(ZipArchiveEntry entry, Budget budget, bool descriptor)
    {
        using var data = Read(entry, budget, XmlBytes);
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
