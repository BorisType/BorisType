#!/usr/bin/env node

import { program } from "commander";
import { runTestsAsync } from "./tester";

interface CliOptions {
  verbose?: boolean;
  nodeCheck?: boolean;
}

async function processTest(files: string[], options: CliOptions) {
  const cwd = process.cwd();

  const workdir = files[0] || cwd;
  const filters = files.slice(1);
  await runTestsAsync(workdir, cwd, filters, {
    verbose: options.verbose ?? false,
    nodeCheck: options.nodeCheck ?? false,
  });
}

program
  .name("botest")
  .description("BorisScript test runner — executes transpiled tests in BS interpreter")
  .version("0.0.1")
  .option("-v, --verbose", "Show all test results including passed")
  .option("--node-check", "Also run tests in Node.js to validate test logic")
  .argument("[files...]", "Build directory followed by exact suite or suite/file.test.js filters")
  .action(processTest);

program.parseAsync(process.argv).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
