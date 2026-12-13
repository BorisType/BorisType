function init() {
  if (!LdsIsServer) return;
  var core = tools.dotnet_host.Object.GetAssembly("mscorlib");
  var root = FilePath(FilePath(AppDirectoryPath(), "components"), "bt_cli_transport_v1");
  var selected = ParseJson(String(core.CallClassStaticMethod("System.IO.File", "ReadAllText", [FilePath(root, "loader.json")])));
  var revision = String(selected.revision);
  if (StrCharCount(revision) < 1 || StrCharCount(revision) > 6) throw "Invalid CLI loader revision";
  for (var i = 0; i < StrCharCount(revision); i++) {
    if (!StrContains("0123456789", StrCharRangePos(revision, i, i + 1))) throw "Invalid CLI loader revision";
  }
  var dir = FilePath(FilePath(root, "loaders"), revision);
  var loader = tools.dotnet_host.Object.GetAssembly(FilePath(dir, "BorisType.CliLoader.V" + revision + ".dll"));
  if (!loader.CallClassStaticMethod("BorisType.CliLoader.Loader", "Register", [root, selected.buildId]))
    throw "BorisType CLI loader registration failed";
}
