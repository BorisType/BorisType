using System.Security.Cryptography;
using System.Text.Json;
using BorisType.CliTransport;
using Xunit;

namespace BorisType.RuntimeBootstrap.Tests;

public sealed class UploadTests : IDisposable
{
    private readonly string root = Directory.CreateTempSubdirectory().FullName;
    private static readonly byte[] Content = "new"u8.ToArray();
    private static readonly string Hash = Convert.ToHexStringLower(SHA256.HashData(Content));

    static UploadTests() => TransportRelease.Uploads = new SemaphoreSlim(16, 16);
    public void Dispose() => Directory.Delete(root, true);

    private JsonElement Start(string? expected = null, string? hash = null)
    {
        var args = JsonSerializer.SerializeToElement(new { kind = "contents", files = new[] {
            new { relative = "a", size = 3, sha256 = Hash, previousSha256 = (string?)null },
            new { relative = "dir/b", size = 3, sha256 = hash ?? Hash, previousSha256 = expected }
        }});
        using var response = JsonDocument.Parse(Uploads.Begin(10, root, args, _ => { }, cancellation: TestContext.Current.CancellationToken));
        var id = response.RootElement.GetProperty("id").GetGuid();
        Uploads.Append(10, root, JsonSerializer.SerializeToElement(new { id, offset = 0, data = "bmV3bmV3" }));
        return JsonSerializer.SerializeToElement(new { id });
    }

    [Fact]
    public void Planning_is_read_only_and_finish_reserves_only_the_manifest_paths()
    {
        var args = JsonSerializer.SerializeToElement(new { kind = "contents", files = new[] {
            new { relative = "a", size = 3 }, new { relative = "dir/b", size = 3 }
        }});
        Assert.Equal("[null,null]", Uploads.Begin(10, root, args, _ => { }, plan: true, TestContext.Current.CancellationToken));
        Assert.Empty(Directory.GetFileSystemEntries(root));
        Assert.Equal(16, TransportRelease.Uploads.CurrentCount);
        var info = Start();
        Assert.Equal<string[]>([Path.Combine(root, "a"), Path.Combine(root, "dir", "b")], Uploads.Targets(10, root, info));
        Uploads.Finish(10, root, info);
        Assert.Equal(JsonSerializer.Serialize(new[] { Hash, Hash }), Uploads.Begin(10, root, args, _ => { }, plan: true, TestContext.Current.CancellationToken));
        Assert.Throws<UnauthorizedAccessException>(() => Uploads.Begin(10, root, args, _ => throw new UnauthorizedAccessException(), plan: true, TestContext.Current.CancellationToken));
    }

    [Fact]
    public void A_stale_plan_aborts_before_publishing_the_first_file()
    {
        var info = Start();
        var path = Path.Combine(Directory.CreateDirectory(Path.Combine(root, "dir")).FullName, "b");
        File.WriteAllText(path, "other");
        using var result = JsonDocument.Parse(Uploads.Finish(10, root, info));
        Assert.Equal("Conflict", result.RootElement.GetProperty("error").GetString());
        Assert.Equal(0, result.RootElement.GetProperty("published").GetInt32());
        Assert.False(File.Exists(Path.Combine(root, "a")));
        Assert.Equal("other", File.ReadAllText(path));
        Assert.Equal(16, TransportRelease.Uploads.CurrentCount);
    }

    [Fact]
    public void Changed_upload_bytes_cannot_replace_the_target_and_partial_progress_is_reported()
    {
        var info = Start(hash: new string('0', 64));
        using var result = JsonDocument.Parse(Uploads.Finish(10, root, info));
        Assert.Equal("ContentChanged", result.RootElement.GetProperty("error").GetString());
        Assert.Equal(1, result.RootElement.GetProperty("published").GetInt32());
        Assert.Equal(1, result.RootElement.GetProperty("failedIndex").GetInt32());
        Assert.Equal("new", File.ReadAllText(Path.Combine(root, "a")));
        Assert.Empty(Directory.GetFileSystemEntries(Path.Combine(root, "dir")));
        Assert.Equal(16, TransportRelease.Uploads.CurrentCount);
    }

    [Fact]
    public void Conditional_uploads_require_explicit_preconditions_for_every_file()
    {
        var first = new { relative = "a", size = 0, sha256 = Hash, previousSha256 = (string?)null };
        foreach (object second in new object[] {
            new { relative = "b", size = 3 },
            new { relative = "b", size = 3, sha256 = Hash },
            new { relative = "b", size = 3, sha256 = Hash, previousSha256 = "" },
            new { relative = "b", size = 3, sha256 = "bad", previousSha256 = Hash }
        })
        {
            var args = JsonSerializer.SerializeToElement(new { kind = "contents", files = new object[] { first, second } });
            Assert.Throws<InvalidDataException>(() => Uploads.Begin(10, root, args, _ => { }, cancellation: TestContext.Current.CancellationToken));
        }
        Assert.Empty(Directory.GetFileSystemEntries(root));
        Assert.Equal(16, TransportRelease.Uploads.CurrentCount);
    }
}
