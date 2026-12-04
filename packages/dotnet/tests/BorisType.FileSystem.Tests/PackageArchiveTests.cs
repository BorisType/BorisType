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
    private static readonly Dictionary<string, string> Forms = new() { ["cost_center"] = "x-local://wtv/wtv_cost_center.xmd" };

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
        PackageArchive.Prepare(nested ? outer : inner, result, Forms, Request(nested ? "from-other-node.zip" : "update.xml"));
        result.Position = 0;
        using var output = new ZipArchive(result);
        Assert.Equal(["objects-0.xml", "desc.xml"], output.Entries.Select(e => e.FullName).ToArray());
        using var doc = output.GetEntry("objects-0.xml")!.Open();
        Assert.True(XNode.DeepEquals(XElement.Parse(Update), XElement.Load(doc)));
        using var description = output.GetEntry("desc.xml")!.Open();
        Assert.Equal("objects-0.xml", XElement.Load(description).Descendants("url").Single().Value);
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
        Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(altered, result, Forms, Request()));
    }

    [Theory]
    [InlineData("different manifest")]
    [InlineData("different selection")]
    [InlineData("other object type")]
    [InlineData("extra package sections")]
    [InlineData("embedded form attribute")]
    [InlineData("unreferenced file")]
    public void Refuses_to_send_unverified_package_contents_to_WebSoft(string change)
    {
        string xml = change switch {
            "other object type" => Update.Replace("cost_center", "other_type"),
            "extra package sections" => Update.Replace("</data>", "<lists/></data>"),
            "embedded form attribute" => Update.Replace("<name>", "<name FORM=\"other\">"),
            _ => Update
        };
        using var archive = Zip(z => {
            Xml(z, "update.xml", xml);
            if (change == "unreferenced file") Xml(z, "unreferenced.xml", "<test/>");
        });
        var request = Request();
        if (change == "different manifest") request["manifest"]![0]!["objectCount"] = 0;
        if (change == "different selection") request["selectedObjects"]!["1"] = true;
        using var result = new MemoryStream();
        Assert.Throws<InvalidDataException>(() => PackageArchive.Prepare(archive, result, Forms, request));
    }
}
