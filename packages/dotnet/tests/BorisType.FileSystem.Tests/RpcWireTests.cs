using System.Text.Json;
using BorisType.CliTransport;
using Xunit;

namespace BorisType.FileSystem.Tests;

public class RpcWireTests
{
    [Fact]
    public void Keeps_lexical_object_keys_when_prefixes_alias_one_namespace()
    {
        using var xml = File.OpenRead(Path.Combine(AppContext.BaseDirectory, "soap-object-qnames.xml"));
        var result = JsonSerializer.SerializeToElement(Wire.FromNative(xml, false)).GetProperty("result");
        Assert.Equal("1", result.GetProperty("p:id").GetProperty("#text").GetString());
        Assert.Equal("2", result.GetProperty("id").GetProperty("#text").GetString());
        Assert.Equal("3", result.GetProperty("q:id").GetProperty("#text").GetString());
        Assert.Equal("1", result.GetProperty("__proto__").GetProperty("polluted").GetProperty("#text").GetString());
        Assert.Equal("own", result.GetProperty("constructor").GetProperty("#text").GetString());
    }
}
