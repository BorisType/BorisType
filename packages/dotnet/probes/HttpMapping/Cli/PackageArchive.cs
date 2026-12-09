using static System.Buffers.Binary.BinaryPrimitives;
using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace BorisType.CliTransport;

// Validate the uploaded ZIP before WebSoft extracts the same archive for preview or import.
internal static class PackageArchive
{
    internal const long MaxBytes = 128L * 1024 * 1024;
    private const long MaxExpanded = 512L * 1024 * 1024;
    private const int XmlBytes = 32 * 1024 * 1024;
    private const int MaxEntries = 10000;
    private static readonly UTF8Encoding Utf8 = new(true, true);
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

    private sealed record Part(string Id, string Type, string Url);
    private sealed record ObjectManifest(string Id, JsonObject Types);

    internal static void Validate(Stream input, JsonObject request)
    {
        var budget = new Budget();
        using var original = OpenZip(input, budget);
        var entries = Index(original, budget);
        var objectParts = new Dictionary<string, ObjectManifest>(StringComparer.Ordinal);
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
                if (entry.FullName.EndsWith(".xml", StringComparison.OrdinalIgnoreCase))
                {
                    if (files) throw new InvalidDataException("File package target must be a ZIP");
                    objectParts[group.Key] = ReadObjectManifest(entry, budget);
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
                    if (objects)
                    {
                        if (!nested.Remove("update.xml", out var xml)) throw new InvalidDataException("Missing update.xml");
                        objectParts[group.Key] = ReadObjectManifest(xml, budget);
                    }
                    ValidateEntries(nested, budget, allowNested: false, descriptorAllowed: false);
                }
            }
            ValidateEntries(entries, budget, allowNested: true, descriptorAllowed: true);
        }
        else if (entries.Remove("update.xml", out var standalone))
        {
            var objects = ReadObjectManifest(standalone, budget);
            parts = [new Part(objects.Id, "objects", "update.xml")];
            objectParts.Add("update.xml", objects);
            ValidateEntries(entries, budget, allowNested: true, descriptorAllowed: false);
        }
        else throw new InvalidDataException("Package descriptor or update.xml missing");

        var manifest = new JsonArray();
        foreach (var p in parts)
        {
            var types = new JsonObject();
            if (p.Type == "objects")
            {
                var objects = objectParts[p.Url];
                if (p.Id != objects.Id) throw new InvalidDataException("Object package ID differs from its descriptor");
                types = objects.Types;
            }
            manifest.Add(new JsonObject { ["id"] = p.Id, ["type"] = p.Type, ["url"] = p.Url, ["objectCount"] = types.Count, ["objectTypes"] = types });
        }
        CheckSelection(request, manifest);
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
            if (type == "custom_file")
            {
                var baseUrl = Scalar(p, "base_url");
                const string prefix = "x-local://custom/";
                if (!baseUrl.StartsWith(prefix, StringComparison.Ordinal)) throw new InvalidDataException("Invalid custom file destination");
                if (baseUrl.Length > prefix.Length) CheckPath(baseUrl[prefix.Length..].TrimEnd('/'));
            }
            parts.Add(new Part(id, type, Scalar(p, "url")));
        }
        return parts;
    }

    private static ObjectManifest ReadObjectManifest(ZipArchiveEntry entry, Budget budget)
    {
        var update = ReadXml(entry, false);
        if (update.Name != "data") throw new InvalidDataException("Invalid object package root");
        var id = Scalar(update.Elements("basic").Single(), "id");
        if (id.Length > 256) throw new InvalidDataException("Invalid object package ID");
        return new ObjectManifest(id, ReadObjectTypes(update, budget));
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
        if (22 + ReadUInt16LittleEndian(eocd[20..]) != eocd.Length ||
            ReadUInt32LittleEndian(eocd[4..]) != 0)
            throw new InvalidDataException("Multi-disk or ambiguous ZIP directory");
        int count = ReadUInt16LittleEndian(eocd[10..]);
        if (count > MaxEntries - budget.Entries || ReadUInt16LittleEndian(eocd[8..]) != count)
            throw new InvalidDataException("ZIP entry count exceeds limit");
        long directory = ReadUInt32LittleEndian(eocd[16..]);
        long directoryEnd = bytes.Length - eocd.Length;
        if (directory + ReadUInt32LittleEndian(eocd[12..]) != directoryEnd)
            throw new InvalidDataException("Unsupported ZIP directory extent");
        Span<byte> header = stackalloc byte[46];
        var ranges = new List<(long Start, long End)>(count);
        bytes.Position = directory;
        for (int i = 0; i < count; i++)
        {
            if (bytes.Position + header.Length > directoryEnd) throw new InvalidDataException("Truncated ZIP directory");
            bytes.ReadExactly(header);
            if (ReadUInt32LittleEndian(header) != 0x02014b50 || ReadUInt16LittleEndian(header[34..]) != 0)
                throw new InvalidDataException("Invalid ZIP central record");
            var name = ReadBytes(bytes, ReadUInt16LittleEndian(header[28..]));
            ushort flags = ReadUInt16LittleEndian(header[8..]), method = ReadUInt16LittleEndian(header[10..]);
            if ((flags & ~0x080e) != 0 || method is not (0 or 8)) throw new InvalidDataException("Unsupported ZIP entry flags or compression");
            string decodedName = ((flags & 0x0800) == 0 ? LegacyZipNames : Utf8).GetString(name);
            var wide = ExtraFields(bytes, ReadUInt16LittleEndian(header[30..]), name, decodedName);
            long size = EntryNumber(header[24..], ref wide), compressed = EntryNumber(header[20..], ref wide);
            long start = EntryNumber(header[42..], ref wide);
            if (!wide.IsEmpty || size > MaxExpanded || compressed > MaxBytes || start > directory)
                throw new InvalidDataException("Invalid ZIP entry size or offset");
            long next = bytes.Position + ReadUInt16LittleEndian(header[32..]);
            bytes.Position = start;
            var endOfEntry = CheckLocalHeader(bytes, flags, method, name, decodedName, size, compressed, ReadUInt32LittleEndian(header[16..]));
            ranges.Add((start, endOfEntry));
            bytes.Position = next;
        }
        if (bytes.Position != directoryEnd) throw new InvalidDataException("ZIP record count mismatch");
        // A sequential extractor must see exactly the entries validated through the central directory.
        long position = 0;
        foreach (var range in ranges.OrderBy(r => r.Start))
        {
            if (range.Start != position) throw new InvalidDataException("Unlisted or overlapping ZIP data");
            position = range.End;
        }
        if (position != directory) throw new InvalidDataException("Unlisted ZIP data before the central directory");
        bytes.Position = 0;
        return new ZipArchive(bytes, ZipArchiveMode.Read, true, LegacyZipNames);
    }

    private static byte[] ReadBytes(Stream input, int size)
    {
        var bytes = new byte[size];
        input.ReadExactly(bytes);
        return bytes;
    }

    private static ReadOnlySpan<byte> ExtraFields(Stream stream, int length, byte[] name, string decodedName)
    {
        ReadOnlySpan<byte> remaining = ReadBytes(stream, length), wide = default;
        while (!remaining.IsEmpty)
        {
            if (remaining.Length < 4 || 4 + ReadUInt16LittleEndian(remaining[2..]) > remaining.Length)
                throw new InvalidDataException("Truncated ZIP extra field");
            int type = ReadUInt16LittleEndian(remaining), size = ReadUInt16LittleEndian(remaining[2..]);
            var value = remaining.Slice(4, size);
            switch (type)
            {
                case 0x0001: // ZIP64 sizes and local header offset
                    if (!wide.IsEmpty || value.IsEmpty) throw new InvalidDataException("Ambiguous ZIP64 field");
                    wide = value;
                    break;
                case 0x7075: // Info-ZIP Unicode Path may be used in place of the ordinary name.
                    if (size < 6 || value[0] != 1 || ReadUInt32LittleEndian(value[1..]) != ~UpdateCrc(uint.MaxValue, name) ||
                        Utf8.GetString(value[5..]) != decodedName) throw new InvalidDataException("Ambiguous ZIP Unicode name");
                    break;
                case 0x000d: // PKWARE Unix may append a link target or device information after its metadata.
                    if (size != 12) throw new InvalidDataException("Unsupported Unix ZIP entry");
                    break;
                case 0x756e: // ASi Unix stores its own file type and can append a link target.
                    if (size != 14 || (ReadUInt16LittleEndian(value[4..]) & 0xf000) is not (0 or 0x4000 or 0x8000))
                        throw new InvalidDataException("Unsupported Unix ZIP entry");
                    break;
            }
            remaining = remaining[(4 + size)..];
        }
        return wide;
    }

    private static long EntryNumber(scoped ReadOnlySpan<byte> field, ref ReadOnlySpan<byte> wide)
    {
        uint number = ReadUInt32LittleEndian(field);
        if (number != uint.MaxValue) return number;
        if (wide.Length < 8) throw new InvalidDataException("Missing ZIP64 field");
        long value = ReadInt64LittleEndian(wide);
        if (value < 0) throw new InvalidDataException("Invalid ZIP64 field");
        wide = wide[8..];
        return value;
    }

    private static long CheckLocalHeader(Stream bytes, ushort flags, ushort method, byte[] name, string decodedName,
        long size, long compressed, uint crc)
    {
        Span<byte> local = stackalloc byte[30];
        bytes.ReadExactly(local);
        if (ReadUInt32LittleEndian(local) != 0x04034b50 || ReadUInt16LittleEndian(local[6..]) != flags ||
            ReadUInt16LittleEndian(local[8..]) != method || !ReadBytes(bytes, ReadUInt16LittleEndian(local[26..])).AsSpan().SequenceEqual(name))
            throw new InvalidDataException("ZIP local header differs from directory");
        var wide = ExtraFields(bytes, ReadUInt16LittleEndian(local[28..]), name, decodedName);
        bool zip64 = !wide.IsEmpty, deferred = (flags & 8) != 0;
        long localSize = EntryNumber(local[22..], ref wide), localCompressed = EntryNumber(local[18..], ref wide);
        uint localCrc = ReadUInt32LittleEndian(local[14..]);
        if (!wide.IsEmpty || localSize != size && !(deferred && localSize == 0) ||
            localCompressed != compressed && !(deferred && localCompressed == 0) || localCrc != crc && !(deferred && localCrc == 0))
            throw new InvalidDataException("ZIP entry size or CRC differs between headers");
        bytes.Position += compressed;
        if (deferred)
        {
            using var data = new BinaryReader(bytes, Encoding.UTF8, leaveOpen: true);
            uint recordedCrc = data.ReadUInt32();
            if (recordedCrc == 0x08074b50) recordedCrc = data.ReadUInt32();
            if (recordedCrc != crc || (zip64 ? data.ReadInt64() : data.ReadUInt32()) != compressed ||
                (zip64 ? data.ReadInt64() : data.ReadUInt32()) != size) throw new InvalidDataException("Invalid ZIP data descriptor");
        }
        return bytes.Position;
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

    private static void ValidateEntries(Dictionary<string,ZipArchiveEntry> entries, Budget budget, bool allowNested, bool descriptorAllowed)
    {
        foreach (var (name, entry) in entries)
        {
            if (name.EndsWith(".xml", StringComparison.OrdinalIgnoreCase))
            {
                using var bytes = Read(entry, XmlBytes);
                ValidateXml(bytes, descriptorAllowed);
            }
            else if (name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase) || HasZipSignature(entry))
            {
                if (!allowNested) throw new InvalidDataException("Package ZIP depth exceeds limit");
                using var bytes = Read(entry, MaxBytes);
                using var nested = OpenZip(bytes, budget);
                ValidateEntries(Index(nested, budget), budget, allowNested: false, descriptorAllowed: true);
            }
            else CopyChecked(entry, MaxExpanded, Stream.Null);
        }
    }

    private static bool HasZipSignature(ZipArchiveEntry entry)
    {
        if (entry.Length < 4) return false;
        using var input = entry.Open();
        Span<byte> prefix = stackalloc byte[4];
        return input.ReadAtLeast(prefix, prefix.Length, throwOnEndOfStream: false) == prefix.Length &&
               ReadUInt32LittleEndian(prefix) is 0x04034b50 or 0x06054b50;
    }

    private static uint UpdateCrc(uint crc, ReadOnlySpan<byte> bytes)
    {
        foreach (byte value in bytes) crc = CrcTable[(crc ^ value) & 255] ^ (crc >> 8);
        return crc;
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
            crc = UpdateCrc(crc, buffer.AsSpan(0, n));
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
        using var text = new StreamReader(data, Utf8, detectEncodingFromByteOrderMarks: false, leaveOpen: true);
        using var reader = XmlReader.Create(text, XmlSettings());
        int nodes = 0;
        while (reader.Read())
        {
            if (reader.NodeType == XmlNodeType.XmlDeclaration && reader.GetAttribute("encoding") is { } encoding &&
                !encoding.Equals("utf-8", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Expected UTF-8 package XML");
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

}
