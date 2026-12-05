using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;
using System.Text.Json.Nodes;
using System.Xml.Linq;
using BorisType.CliTransport;
using Xunit;

namespace BorisType.FileSystem.Tests;

public class PackageArchiveTests
{
    private const string Update = "<data><basic><id>part</id></basic><cost_centers><cost_center><id>0x20000000000001</id><name>Юг</name></cost_center></cost_centers></data>";

    private static JsonObject Request(string url = "update.xml") => new()
    {
        ["operation"] = "import",
        ["selectedPackages"] = new JsonObject { ["part"] = true },
        ["selectedObjects"] = new JsonObject { ["9007199254740993"] = true },
        ["manifest"] = new JsonArray(new JsonObject {
            ["id"] = "part", ["type"] = "objects", ["url"] = url, ["objectCount"] = 1,
            ["objectTypes"] = new JsonObject { ["9007199254740993"] = "cost_center" }
        })
    };

    private static MemoryStream Zip(Action<ZipArchive> write, Encoding? entryNameEncoding = null)
    {
        var file = new MemoryStream();
        using (var zip = new ZipArchive(file, ZipArchiveMode.Create, true, entryNameEncoding)) write(zip);
        file.Position = 0;
        return file;
    }

    private static void Xml(ZipArchive zip, string name, string text)
    {
        using var writer = new StreamWriter(zip.CreateEntry(name).Open());
        writer.Write(text);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Rebuilds_checked_data_and_supplies_only_generated_paths_to_the_platform(bool nested)
    {
        using var inner = Zip(z => Xml(z, "update.xml", Update));
        using var outer = Zip(z => {
            Xml(z, "desc.xml", "<download_packages><download_package><id>part</id><type>objects</type><url>from-other-node.zip</url></download_package></download_packages>");
            using var entry = z.CreateEntry("from-other-node.zip").Open();
            inner.CopyTo(entry);
        });
        inner.Position = 0;
        using var result = new MemoryStream();
        PackageArchive.Prepare(nested ? outer : inner, result, Request(nested ? "from-other-node.zip" : "update.xml"));
        result.Position = 0;
        using var output = new ZipArchive(result);
        Assert.Equal(["objects-0.xml", "desc.xml"], output.Entries.Select(e => e.FullName).ToArray());
        using var doc = output.GetEntry("objects-0.xml")!.Open();
        Assert.True(XNode.DeepEquals(XElement.Parse(Update), XElement.Load(doc)));
        using var description = output.GetEntry("desc.xml")!.Open();
        Assert.Equal("objects-0.xml", XElement.Load(description).Descendants("url").Single().Value);
    }

    private const string Description = "<download_packages><download_package><id>part</id><type>objects</type><url>part.xml</url></download_package></download_packages>";

    [Theory]
    [InlineData(437)]
    [InlineData(65001)]
    public void Matches_non_ascii_descriptor_targets_in_legacy_and_utf8_archives(int codePage)
    {
        const string target = "café.xml";
        var encoding = CodePagesEncodingProvider.Instance.GetEncoding(codePage) ?? Encoding.GetEncoding(codePage);
        using var source = Zip(z => {
            Xml(z, "desc.xml", Description.Replace("part.xml", target));
            Xml(z, target, Update);
        }, encoding);
        using var normalized = new MemoryStream();
        PackageArchive.Prepare(source, normalized, Request(target));
        using var output = new ZipArchive(normalized);
        using var update = output.GetEntry("objects-0.xml")!.Open();
        Assert.True(XNode.DeepEquals(XElement.Parse(Update), XElement.Load(update)));
    }

    private static MemoryStream Described(Action<ZipArchive> supplement) => Zip(z => {
        Xml(z, "desc.xml", Description);
        Xml(z, "part.xml", Update);
        supplement(z);
    });

    [Theory]
    [InlineData("preview")]
    [InlineData("import")]
    public void Descriptor_controls_which_verified_entries_reach_native(string operation)
    {
        using var source = Described(z => {
            Xml(z, "README.txt", "Notes from the package author");
            Xml(z, "update.xml", "<unused/>");
            using var nested = Zip(bundle => Xml(bundle, "desc.xml",
                "<download_packages SPXML-FORM='x-local://wtv/wtv_form_download_packages.xmd'/>"));
            using var entry = z.CreateEntry("documentation.zip").Open();
            nested.CopyTo(entry);
        });
        var request = Request("part.xml");
        request["operation"] = operation;
        using var normalized = new MemoryStream();
        PackageArchive.Prepare(source, normalized, request);
        using var output = new ZipArchive(normalized);
        Assert.Equal(["objects-0.xml", "desc.xml"], output.Entries.Select(e => e.FullName).ToArray());
    }

    [Theory]
    [InlineData("extra.xml", "XML", false)]
    [InlineData("notes.zip", "XML", true)]
    [InlineData("notes.bin", "XML", true)]
    [InlineData("notes.zip", "count", true)]
    [InlineData("notes.zip", "depth", true)]
    public void Supplemental_content_is_checked_with_the_same_limits_as_referenced_parts(string name, string error, bool nested)
    {
        using var source = Described(z => {
            if (!nested) { Xml(z, name, "<extra FORM='unregistered'/>"); return; }
            using var extra = Zip(bundle => {
                if (error == "count")
                    for (int i = 0; i < 9998; i++) bundle.CreateEntry($"entry-{i}");
                else if (error == "depth")
                {
                    using var third = Zip(z => Xml(z, "data", "attachment"));
                    using var attachment = bundle.CreateEntry("extra.bin").Open();
                    third.CopyTo(attachment);
                }
                else Xml(bundle, "extra.xml", "<extra FORM='unregistered'/>");
            });
            using var entry = z.CreateEntry(name).Open();
            extra.CopyTo(entry);
        });
        using var normalized = new MemoryStream();
        var failure = Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(source, normalized, Request("part.xml")));
        Assert.Contains(error, failure.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void Package_identifiers_are_metadata_and_generated_urls_address_the_content()
    {
        const string id = "Regional/2026: Отчёт";
        using var source = Zip(z => Xml(z, "update.xml", Update.Replace("<id>part</id>", $"<id>{id}</id>")));
        var request = Request();
        request["selectedPackages"] = new JsonObject { [id] = true };
        request["manifest"]![0]!["id"] = id;
        using var normalized = new MemoryStream();
        PackageArchive.Prepare(source, normalized, request);
        using var output = new ZipArchive(normalized);
        using var desc = output.GetEntry("desc.xml")!.Open();
        var part = XElement.Load(desc).Element("download_package")!;
        Assert.Equal(id, part.Element("id")!.Value);
        Assert.Equal("objects-0.xml", part.Element("url")!.Value);
    }

    [Fact]
    public void Ignored_files_share_the_expanded_byte_budget_with_the_described_content()
    {
        using var source = Described(z => {
            z.CreateEntry("notes1.bin");
            z.CreateEntry("notes2.bin");
        });
        var bytes = source.ToArray();
        // Include both large declared supplemental lengths in preflight before opening their streams.
        int position = (int)BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(bytes.Length - 6));
        for (int i = 0; i < 4; i++)
        {
            var record = bytes.AsSpan(position);
            if (i >= 2) BinaryPrimitives.WriteUInt32LittleEndian(record[24..], 256 * 1024 * 1024);
            position += 46 + BinaryPrimitives.ReadUInt16LittleEndian(record[28..]) +
                BinaryPrimitives.ReadUInt16LittleEndian(record[30..]) + BinaryPrimitives.ReadUInt16LittleEndian(record[32..]);
        }
        using var oversized = new MemoryStream(bytes);
        using var normalized = new MemoryStream();
        var failure = Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(oversized, normalized, Request("part.xml")));
        Assert.Contains("size", failure.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void Ignored_files_must_have_a_valid_checksum()
    {
        using var source = Described(z => Xml(z, "README.txt", "notes"));
        var bytes = source.ToArray();
        int lastRecord = bytes.AsSpan().LastIndexOf(new byte[] { 0x50, 0x4b, 0x01, 0x02 });
        bytes[lastRecord + 16] ^= 1;
        using var corrupt = new MemoryStream(bytes);
        using var normalized = new MemoryStream();
        var failure = Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(corrupt, normalized, Request("part.xml")));
        Assert.Contains("CRC", failure.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Theory]
    [InlineData(1, true)]
    [InlineData(5000, false)]
    public void Selected_parts_can_share_one_verified_payload_within_the_native_extraction_budget(int entryCount, bool fits)
    {
        const string part = "<download_package><id>{0}</id><type>web</type><url>assets.zip</url></download_package>";
        using var assets = Zip(z => {
            for (int i = 0; i < entryCount; i++) Xml(z, $"file-{i}.txt", "Web");
        });
        using var source = Zip(z => {
            Xml(z, "desc.xml", "<download_packages>" + string.Format(part, "first") + string.Format(part, "second") + "</download_packages>");
            using var entry = z.CreateEntry("assets.zip").Open();
            assets.CopyTo(entry);
        });
        var request = new JsonObject {
            ["operation"] = "import", ["includeFiles"] = true,
            ["selectedPackages"] = new JsonObject { ["first"] = true, ["second"] = true }, ["selectedObjects"] = new JsonObject(),
            ["manifest"] = new JsonArray(new[] { "first", "second" }.Select(id => new JsonObject {
                ["id"] = id, ["type"] = "web", ["url"] = "assets.zip", ["objectCount"] = 0, ["objectTypes"] = new JsonObject()
            }).ToArray())
        };
        using var normalized = new MemoryStream();
        if (!fits)
        {
            Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(source, normalized, request));
            return;
        }
        PackageArchive.Prepare(source, normalized, request);
        using var output = new ZipArchive(normalized);
        using var desc = output.GetEntry("desc.xml")!.Open();
        var urls = XElement.Load(desc).Descendants("url").Select(x => x.Value).ToArray();
        Assert.Equal(2, urls.Length);
        Assert.Equal(urls[0], urls[1]);
        Assert.NotNull(output.GetEntry(urls[0]));
    }

    [Fact]
    public void Reads_other_document_types_and_optional_sections_from_the_uploaded_archive()
    {
        string update = Update.Replace("cost_center", "subdivision").Replace("</data>", "<custom_templates/><access_roles/><lists/><deleted_objects/></data>");
        using var archive = Zip(z => Xml(z, "update.xml", update));
        var request = Request();
        request["manifest"]![0]!["objectTypes"]!["9007199254740993"] = "subdivision";
        request["includeLists"] = true;
        using var result = new MemoryStream();
        PackageArchive.Prepare(archive, result, request);
        using var output = new ZipArchive(result);
        using var doc = output.GetEntry("objects-0.xml")!.Open();
        Assert.True(XNode.DeepEquals(XElement.Parse(update), XElement.Load(doc)));
    }

    [Theory]
    [InlineData("courses")]
    [InlineData("web")]
    [InlineData("custom_file")]
    public void Transfers_selected_file_packages_with_their_relative_asset_paths(string type)
    {
        using var assets = Zip(z => Xml(z, "media/карта.txt", "Схема"));
        using var archive = Zip(z => {
            Xml(z, "desc.xml", $"<download_packages><download_package><id>part</id><type>{type}</type><url>assets.zip</url><base_url>x-local://custom/test/</base_url></download_package></download_packages>");
            using var entry = z.CreateEntry("assets.zip").Open();
            assets.CopyTo(entry);
        });
        var request = Request("assets.zip");
        request["includeFiles"] = true;
        request["selectedObjects"] = new JsonObject();
        var part = request["manifest"]![0]!;
        part["type"] = type;
        part["objectCount"] = 0;
        part["objectTypes"] = new JsonObject();
        using var result = new MemoryStream();
        PackageArchive.Prepare(archive, result, request);
        using var output = new ZipArchive(result);
        using var stream = output.GetEntry("files-0.zip")!.Open();
        using var files = new ZipArchive(stream);
        using var text = new StreamReader(files.GetEntry("media/карта.txt")!.Open());
        Assert.Equal("Схема", text.ReadToEnd());
    }

    [Theory]
    [InlineData("../image.png")]
    [InlineData("/image.png")]
    [InlineData("media/%2F.png")]
    public void Rejects_file_payload_paths_outside_the_archive_contract(string name)
    {
        using var archive = Zip(z => {
            Xml(z, "update.xml", Update);
            Xml(z, name, "fixture");
        });
        using var result = new MemoryStream();
        Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(archive, result, Request()));
    }

    [Fact]
    public void Preserves_object_attachments_and_checks_their_xml()
    {
        const string metadata = "<meta xmlns='urn:metadata' value='info'/>";
        using var archive = Zip(z => {
            Xml(z, "update.xml", Update);
            Xml(z, "media/label.xml", metadata);
        });
        using var result = new MemoryStream();
        PackageArchive.Prepare(archive, result, Request());
        using var output = new ZipArchive(result);
        using var part = output.GetEntry("objects-0.zip")!.Open();
        using var bundle = new ZipArchive(part);
        using var attachment = new StreamReader(bundle.GetEntry("media/label.xml")!.Open());
        Assert.Equal(metadata, attachment.ReadToEnd());

        using var invalid = Zip(z => {
            Xml(z, "update.xml", Update);
            Xml(z, "media/label.xml", "<meta FORM='unregistered'/>");
        });
        using var rejected = new MemoryStream();
        Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(invalid, rejected, Request()));
    }

    [Fact]
    public void Checks_directory_record_count_before_materializing_entries()
    {
        using var original = Zip(z => Xml(z, "update.xml", Update));
        byte[] bytes = original.ToArray();
        BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(bytes.Length - 14), 0);
        BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(bytes.Length - 12), 0);
        using var altered = new MemoryStream(bytes);
        using var result = new MemoryStream();
        Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(altered, result, Request()));
    }

    [Theory]
    [InlineData("different manifest")]
    [InlineData("different selection")]
    [InlineData("other object type")]
    [InlineData("embedded form attribute")]
    [InlineData("unreferenced descriptor entry")]
    public void Refuses_to_send_unverified_package_contents_to_WebSoft(string change)
    {
        string xml = change switch {
            "other object type" => Update.Replace("cost_center", "other_type"),
            "embedded form attribute" => Update.Replace("<name>", "<name FORM=\"other\">"),
            _ => Update
        };
        using var archive = Zip(z => {
            Xml(z, "update.xml", xml);
            if (change == "unreferenced descriptor entry") Xml(z, "desc.xml", "<download_packages><download_package><id>part</id><type>objects</type><url>missing.xml</url></download_package></download_packages>");
        });
        var request = Request();
        if (change == "different manifest") request["manifest"]![0]!["objectCount"] = 0;
        if (change == "different selection") request["selectedObjects"]!["1"] = true;
        using var result = new MemoryStream();
        Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(archive, result, request));
    }
}
