using System.Diagnostics;

namespace BorisType.RuntimeBootstrap;

internal sealed class ArtifactStore(string root)
{
    internal string Root { get; } = Path.IsPathFullyQualified(root) ? Path.GetFullPath(root) : throw new InstallFailure("InvalidRoot");

    internal FileStream Lock()
    {
        SafeDirectory(Root);
        string path = Path.Combine(Root, ".install.lock");
        RejectLink(path);
        var timer = Stopwatch.StartNew();
        while (true)
        {
            try { return new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
            catch (IOException) when (timer.ElapsedMilliseconds < 5000) { Thread.Sleep(25); }
        }
    }

    internal static void SafeDirectory(string path)
    {
        RejectAncestors(path);
        Directory.CreateDirectory(path);
        RejectAncestors(path);
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    internal static void RejectAncestors(string path)
    {
        for (string? current = Path.GetFullPath(path); current is not null; current = Path.GetDirectoryName(current)) RejectLink(current);
    }

    private static void RejectLink(string path)
    {
        if (new FileInfo(path).LinkTarget is not null || new DirectoryInfo(path).LinkTarget is not null ||
            ((File.Exists(path) || Directory.Exists(path)) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0))
            throw new InstallFailure("UnsafePath");
    }
}
