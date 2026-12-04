using System.Buffers.Binary;
using System.IO.Compression;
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

    private static MemoryStream Zip(Action<ZipArchive> write)
    {
        var file = new MemoryStream();
        using (var zip = new ZipArchive(file, ZipArchiveMode.Create, true)) write(zip);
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
