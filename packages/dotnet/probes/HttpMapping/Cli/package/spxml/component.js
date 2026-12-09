function init() {
  if (!LdsIsServer) return;
  var assembly = tools.dotnet_host.Object.GetAssembly("BorisType.CliTransport.V1.dll");
  if (!assembly.CallClassStaticMethod("BorisType.CliTransport.Mapping", "Register", []))
    throw "BorisType CLI HTTP mapping registration failed";
}
