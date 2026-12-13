function init() {
  if (!LdsIsServer) return;
  var core = tools.dotnet_host.Object.GetAssembly("mscorlib");
  var root = FilePath(FilePath(AppDirectoryPath(), "components"), "bt_cli_transport_v1");
  var release = ParseJson(String(core.CallClassStaticMethod("System.IO.File", "ReadAllText", [FilePath(root, "active.json")])));
  var version = String(release.version);
  if (StrCharCount(version) < 5 || StrCharCount(version) > 32 || StrContains(version, "..")) throw "Invalid CLI release version";
  for (var i = 0; i < StrCharCount(version); i++) {
    if (!StrContains("0123456789.", StrCharRangePos(version, i, i + 1))) throw "Invalid CLI release number";
  }
  var dir = FilePath(FilePath(root, "releases"), version);
  // An interrupted migration can still select the previous release.
  for (var j = 0; j < ArrayCount(release.files); j++) {
    if (release.files[j].path != "release/BorisType.CliLoader.V1.dll") continue;
    var loader = tools.dotnet_host.Object.GetAssembly(FilePath(dir, "BorisType.CliLoader.V1.dll"));
    if (!loader.CallClassStaticMethod("BorisType.CliLoader.Loader", "Register", [root, version, release.buildId]))
      throw "BorisType CLI loader registration failed";
    return;
  }
  var assembly = tools.dotnet_host.Object.GetAssembly(FilePath(dir, "BorisType.CliTransport.V" + version + ".dll"));
  if (!assembly.CallClassStaticMethod("BorisType.CliTransport.Mapping", "RegisterCompiled", [release.buildId]))
    throw "BorisType CLI HTTP mapping registration failed";
}
