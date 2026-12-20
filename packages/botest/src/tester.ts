import chalk from "chalk";
import { evalBorisScriptAsync } from "./borisscript/runner";
import { runCodeCheck, formatCodeCheckViolations } from "./code-checks";
import { checkTsxAvailable, runTestInNode } from "./node-runner";
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { relative, join, resolve } from "path";
import type { TestCase, TestResult, TestAssertionResult, TestStatus, TestSuite, RunOptions } from "./types";

/** Converts a Windows path to POSIX format. */
function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Resolve every filter before either runner starts. Both use the same registered files. */
export function selectSuites(workdir: string, filters: string[]): TestSuite[] {
  const requested = new Set(filters.map(toPosixPath));
  const requestedDirs = new Set([...requested].map((filter) => filter.split("/", 1)[0]));
  const unmatched = new Set(requested);
  const suites: TestSuite[] = [];

  for (const dir of readdirSync(workdir)) {
    if (requestedDirs.size > 0 && !requestedDirs.has(dir)) continue;
    const dirPath = join(workdir, dir);
    if (!statSync(dirPath).isDirectory()) continue;

    const suiteFile = join(dirPath, "_suite.json");
    if (!existsSync(suiteFile)) continue;

    let config: Partial<TestSuite> & { disabled?: boolean };
    try {
      config = JSON.parse(readFileSync(suiteFile, "utf-8"));
    } catch {
      console.log(`${chalk.bgRedBright(` ${dir} `)} - failed to parse _suite.json`);
      continue;
    }

    // A known empty or disabled suite contributes no tests to a combined run.
    unmatched.delete(dir);
    if (config.disabled === true) continue;

    const wholeSuite = requested.size === 0 || requested.has(dir);
    const tests: TestSuite["tests"] = {};
    for (const file of readdirSync(dirPath)) {
      if (!file.endsWith(".test.js")) continue;
      const path = `${dir}/${file}`;
      if (!wholeSuite && !requested.has(path)) continue;
      const name = config.tests?.[file];
      if (!name) {
        console.log(chalk.bgYellowBright(` ${path} `) + " - skipping test not included in _suite.json");
        continue;
      }
      unmatched.delete(path);
      tests[file] = name;
    }

    if (Object.keys(tests).length > 0) {
      suites.push({
        dirPath,
        name: config.name || "Unnamed Suite",
        tests,
        nodeCheck: config.nodeCheck,
        skipNodeCheck: config.skipNodeCheck,
        codeChecks: config.codeChecks,
      });
    }
  }

  if (unmatched.size > 0) {
    const names = [...unmatched].map((filter) => JSON.stringify(filter)).join(", ");
    throw new Error(`Unknown test filters: ${names}. Use a suite directory or a registered suite/file.test.js.`);
  }
  if (suites.length === 0) {
    throw new Error(`No tests selected in ${workdir}. Check the build, filters and _suite.json registrations.`);
  }
  return suites.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Main entry point for the test runner. Discovers suites, filters them,
 * executes all matching tests, and prints the report.
 *
 * @param filePath - Relative or absolute path to the test build directory.
 * @param cwdPath - Current working directory (used for resolving relative paths).
 * @param filters - Optional list of suite/test path filters.
 * @param options - Runner options (verbose, etc.).
 */
export async function runTestsAsync(
  filePath: string,
  cwdPath: string,
  filters: string[] = [],
  options: RunOptions = { verbose: false, nodeCheck: false },
): Promise<void> {
  const testResults: TestResult[] = [];
  const workdir = resolve(cwdPath, filePath);
  const { verbose } = options;

  const suites = selectSuites(workdir, filters);
  const startTime = new Date();
  try {
    await loadTestEnv();
  } catch (err) {
    console.error(chalk.red("Failed to load test environment:"), err);
    process.exit(1);
  }

  for (let i = 0; i < suites.length; i++) {
    const suite = suites[i];
    const suiteResults: TestResult[] = [];

    if (i > 0) console.log();

    if (verbose) {
      console.log(chalk.bgCyanBright(` ${suite.name} `));
    }

    for (const [testFileName, testName] of Object.entries(suite.tests)) {
      const testFilePath = join(suite.dirPath, testFileName);
      let testFileContent = readFileSync(testFilePath, "utf-8");
      if (testFileContent.charCodeAt(0) === 0xfeff) {
        testFileContent = testFileContent.slice(1);
      }

      const testCase: TestCase = {
        filePath: relative(cwdPath, testFilePath),
        suite: suite.name,
        name: testName,
        code: testFileContent,
      };

      // Code checks: validate compiled output before BS execution
      const codeCheckRule = suite.codeChecks?.[testFileName];
      if (codeCheckRule) {
        const checkResult = runCodeCheck(testFileContent, codeCheckRule);
        if (!checkResult.passed) {
          const testResult: TestResult = {
            suite: suite.name,
            name: testName,
            status: "FAILED",
            time: 0,
            error: formatCodeCheckViolations(checkResult.violations),
          };
          suiteResults.push(testResult);
          printTestResult(testCase, testResult);
          continue;
        }
      }

      const testResult = await runTestAsync(testCase);
      suiteResults.push(testResult);

      if (verbose || testResult.status !== "PASSED") {
        printTestResult(testCase, testResult);
      }
    }

    testResults.push(...suiteResults);
    printSuiteStatus(suite.name, suiteResults, verbose);
  }

  printTestReport(
    suites.map((suite) => suite.name),
    startTime,
    testResults,
  );

  if (options.nodeCheck) {
    runNodeChecks(workdir, suites, verbose);
  }

  if (testResults.some((result) => result.status === "FAILED" || result.status === "SKIPPED")) {
    process.exit(1);
  }
}

/** Loads the BorisScript runtime, polyfills, module system, and botest asserts. */
async function loadTestEnv() {
  await evalBorisScriptAsync(`
    RegisterCodeLibrary("x-local://packages/builtin-runtime/build/polyfill.js");
    RegisterCodeLibrary("x-local://packages/builtin-runtime/build/semantic.js");
    RegisterCodeLibrary("x-local://packages/builtin-runtime/build/destructuring.js");
    RegisterCodeLibrary("x-local://packages/builtin-runtime/build/require.js");
    RegisterCodeLibrary("x-local://packages/builtin-runtime/build/cache.js");
    RegisterCodeLibrary("x-local://packages/builtin-runtime/build/filemap.js");

    bt.init_polyfill();
    bt.init_require();
    bt.init_cache();

    RegisterCodeLibrary("x-local://packages/builtin-botest/build/index.js");
    botest.init();

    bt.loadFileMap("x-local://tests/build/filemap.json");
  `);
}

/**
 * Executes a single test case in the BorisScript interpreter and parses
 * the result protocol (`TEST-RUNNER:exit:N`, `TEST-RUNNER:assert:{json}`).
 */
async function runTestAsync(testCase: TestCase): Promise<TestResult> {
  const testCode = testCase.code + "\n";

  let status: TestStatus = "SKIPPED";
  let assertion: TestAssertionResult | undefined = undefined;
  let error: any = undefined;

  let resultValue: any = null;
  let resultError: Error | null = null;

  const startTime = Date.now();
  try {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    resultValue = await evalBorisScriptAsync(testCode, testCase.filePath);
  } catch (error) {
    resultError = error as Error;
  }

  const endTime = Date.now();

  const timeMs = endTime - startTime;
  const errorStr = String((resultError as any)?.errorCode ?? (resultError as any)?.customText);

  if (errorStr === "undefined") {
    status = "SKIPPED";
    return {
      suite: testCase.suite,
      name: testCase.name,
      status: status,
      time: timeMs,
    };
  }

  if (!errorStr.startsWith("TEST-RUNNER")) {
    status = "FAILED";
    error = resultError;

    return {
      suite: testCase.suite,
      name: testCase.name,
      status: status,
      time: timeMs,
      error,
    };
  }

  const [_, command, ...args] = errorStr.split(":");
  const arg = args.join(":");

  switch (command) {
    case "exit": {
      const exitCode = parseInt(args.join(":"));
      if (exitCode === 0) {
        status = "PASSED";
      } else {
        status = "FAILED";
        error = resultError;
      }
      break;
    }
    case "assert": {
      const { message, expected, actual } = JSON.parse(arg);
      status = "FAILED";
      assertion = {
        message,
        expected,
        actual,
      };
      break;
    }
    default: {
      status = "FAILED";
      error = resultError;
      break;
    }
  }

  return {
    suite: testCase.suite,
    name: testCase.name,
    status,
    time: timeMs,
    assertion,
    error,
  };
}

/**
 * Prints a one-line suite summary after all its tests have been executed.
 *
 * In compact mode (non-verbose): prints the suite header with aggregated status.
 * In verbose mode: prints only the status line (header was already printed).
 *
 * Format examples:
 * - ` Array  ✓ 21 passed (120ms)`
 * - ` Semantic  ✗ 10 passed, 2 failed (85ms)`
 */
function printSuiteStatus(suiteName: string, results: TestResult[], verbose: boolean): void {
  const totalTime = results.reduce((sum, r) => sum + r.time, 0);
  const passed = results.filter((r) => r.status === "PASSED").length;
  const failed = results.filter((r) => r.status === "FAILED").length;
  const skipped = results.filter((r) => r.status === "SKIPPED").length;

  const timePart = chalk.blue(`${totalTime.toFixed(0)}ms`);

  const parts: string[] = [];
  if (passed > 0) parts.push(chalk.green(`${passed} passed`));
  if (failed > 0) parts.push(chalk.red(`${failed} failed`));
  if (skipped > 0) parts.push(chalk.yellow(`${skipped} skipped`));

  let icon: string;
  let nameColor: (s: string) => string;

  if (failed > 0) {
    icon = chalk.red("✗");
    nameColor = chalk.red;
  } else if (skipped > 0) {
    icon = chalk.yellow("⚠");
    nameColor = chalk.yellow;
  } else {
    icon = chalk.green("✓");
    nameColor = chalk.green;
  }

  if (verbose) {
    console.log(`${icon} ${parts.join(", ")} (${timePart})`);
  } else {
    console.log(`${nameColor(` ${suiteName} `)} ${icon} ${parts.join(", ")} (${timePart})`);
  }
}

/** Prints a single test result line with colored status and timing. */
function printTestResult(testCase: TestCase, testResult: TestResult) {
  let statusFormatted = "";
  const testNameFormatted = chalk.white(testCase.name);
  let timeFormatted = chalk.blue(`${testResult.time.toFixed(0)}ms`);

  if (testResult.status === "PASSED") {
    statusFormatted = chalk.green(testResult.status.padEnd(8));
  } else if (testResult.status === "SKIPPED") {
    statusFormatted = chalk.yellow(testResult.status.padEnd(8));
  } else {
    statusFormatted = chalk.red(testResult.status.padEnd(8));
  }

  console.log(chalk.gray(`${statusFormatted} ${testNameFormatted} (${timeFormatted})`));

  if (testResult.status === "FAILED") {
    const testAssertion = testResult.assertion;
    if (testAssertion) {
      const assertionString = [testAssertion.message, `Expected: ${testAssertion.expected}`, `Actual: ${testAssertion.actual}`]
        .map((line) => `  ${chalk.gray(line)}`)
        .join("\n");
      console.log(assertionString);
    }

    const testError = testResult.error;
    if (testError) {
      const errorLineNumber = getErrorLineNumber(testError);
      console.log(testError);
      console.log(`  Error in test "${testCase.name}" at line ${errorLineNumber}:`);
      outputTestCode(testCase.code, -1);
    }
  }
}

function getErrorLineNumber(error: any): number {
  const errorCustomText = (error as any)?.customText as string | undefined;

  if (errorCustomText !== undefined && errorCustomText.startsWith("JavaScript syntax error.")) {
    const errorLineMatch = errorCustomText.match(/line (\d+)/);
    const errorLineNumber: number = errorLineMatch && errorLineMatch[1] ? parseInt(errorLineMatch[1], 10) : -1;

    return errorLineNumber;
  } else {
    const errorLine = (error as any)?.callStack?.find(Boolean)?.sourceLineIndex as number | undefined;

    return errorLine !== undefined ? errorLine + 1 : -1;
  }
}

function outputTestCode(code: string, contrastLineNumber: number) {
  code = code
    .split("\n")
    .map((line, index) => {
      const realLineNumber = index + 1;
      if (realLineNumber === contrastLineNumber) {
        return chalk.bgRed(`${realLineNumber.toString().padStart(4, " ")} | ${line}`);
      } else {
        return `${realLineNumber.toString().padStart(4, " ")} | ${line}`;
      }
    })
    .join("\n");

  console.log(code);
}

/** Prints the final summary report with suite/test counts and timing. */
function printTestReport(suiteNames: string[], startTime: Date, testResults: TestResult[]) {
  const totalDuration = testResults.reduce((sum, r) => sum + r.time, 0);
  const totalTestsCount = testResults.length;
  const totalSuitesCount = suiteNames.length;

  const passedTests = testResults.filter((r) => r.status === "PASSED");
  const failedTests = testResults.filter((r) => r.status === "FAILED");
  const skippedTests = testResults.filter((r) => r.status === "SKIPPED");

  const passedSuites = new Set(suiteNames);
  const failedSuites = new Set(failedTests.map((r) => r.suite));
  const skippedSuites = new Set(skippedTests.map((r) => r.suite));

  failedSuites.forEach((s) => passedSuites.delete(s));
  skippedSuites.forEach((s) => passedSuites.delete(s));

  const passedSuitesCount = passedSuites.size;
  const failedSuitesCount = failedSuites.size;
  const skippedSuitesCount = skippedSuites.size;
  const passedTestsCount = passedTests.length;
  const failedTestsCount = failedTests.length;
  const skippedTestsCount = skippedTests.length;

  const passedSuitesFormatted = chalk.green(`${passedSuitesCount} passed`);
  const failedSuitesFormatted = chalk.red(`${failedSuitesCount} failed`);
  const skippedSuitesFormatted = chalk.yellow(`${skippedSuitesCount} skipped`);
  const totalSuitesFormatted = `${totalSuitesCount}`;
  const passedTestsFormatted = chalk.green(`${passedTestsCount} passed`);
  const failedTestsFormatted = chalk.red(`${failedTestsCount} failed`);
  const skippedTestsFormatted = chalk.yellow(`${skippedTestsCount} skipped`);
  const totalTestsFormatted = `${totalTestsCount}`;

  let testFilesFormatted = "";
  let testsFormatted = "";
  const runAtFormatted = chalk.white(startTime.toISOString().replace("T", " ").substring(0, 19));
  const durationFormatted = chalk.blue(`${totalDuration.toFixed(0)}ms`);

  if (failedTestsCount === 0 && skippedTestsCount === 0) {
    testFilesFormatted = `${passedSuitesFormatted} (${totalSuitesFormatted})`;
    testsFormatted = `${passedTestsFormatted} (${totalTestsFormatted})`;
  } else {
    const suiteParts = [];
    const testParts = [];

    if (failedSuitesCount > 0) suiteParts.push(failedSuitesFormatted);
    if (skippedSuitesCount > 0) suiteParts.push(skippedSuitesFormatted);
    suiteParts.push(passedSuitesFormatted);

    if (failedTestsCount > 0) testParts.push(failedTestsFormatted);
    if (skippedTestsCount > 0) testParts.push(skippedTestsFormatted);
    testParts.push(passedTestsFormatted);

    testFilesFormatted = `${suiteParts.join(" | ")} (${totalSuitesFormatted})`;
    testsFormatted = `${testParts.join(" | ")} (${totalTestsFormatted})`;
  }

  console.log();
  console.log(chalk.gray(`  Suites:  ${testFilesFormatted}`));
  console.log(chalk.gray(`   Tests:  ${testsFormatted}`));
  console.log(chalk.gray(`  Run at:  ${runAtFormatted}`));
  console.log(chalk.gray(`Duration:  ${durationFormatted}`));
  console.log();

  if (failedTestsCount === 0 && skippedTestsCount === 0) {
    console.log(chalk.green("ALL TESTS PASSED"));
  } else {
    console.log(chalk.red("SOME TESTS FAILED"));
  }
}

// ---------------------------------------------------------------------------
// Node.js Validation
// ---------------------------------------------------------------------------

/**
 * Runs all matching tests in Node.js (via tsx) to validate that the test
 * logic is correct independently of the BorisScript interpreter.
 *
 * Results are printed as a separate section and do NOT affect the exit code
 * (node failures are warnings, not hard failures).
 */
function runNodeChecks(workdir: string, suites: TestSuite[], verbose: boolean): void {
  if (!checkTsxAvailable()) {
    console.log();
    console.log(chalk.yellow("  tsx not installed, skipping Node.js validation"));
    console.log(chalk.gray("  Install: pnpm add tsx"));
    return;
  }

  const sourceDir = resolve(workdir, "..", "src");
  if (!existsSync(sourceDir)) {
    console.log();
    console.log(chalk.yellow("  Source directory not found, skipping Node.js validation"));
    return;
  }

  console.log();
  console.log(chalk.bgMagentaBright(" Node.js Validation "));

  let totalPassed = 0;
  let totalFailed = 0;
  let totalSkipped = 0;

  for (const suite of suites) {
    if (suite.nodeCheck === false) {
      const testCount = Object.keys(suite.tests).length;
      totalSkipped += testCount;
      if (verbose) {
        console.log(chalk.gray(`  ${chalk.yellow("SKIP")} ${suite.name} (nodeCheck: false)`));
      }
      continue;
    }

    let suitePassed = 0;
    let suiteFailed = 0;
    let suiteSkipped = 0;

    for (const [testFileName, testName] of Object.entries(suite.tests)) {
      const testFilePath = join(suite.dirPath, testFileName);
      // Per-test skip
      if (suite.skipNodeCheck?.includes(testFileName)) {
        suiteSkipped++;
        if (verbose) {
          console.log(chalk.gray(`    ${chalk.yellow("SKIP")} ${testName} (skipNodeCheck)`));
        }
        continue;
      }

      // Derive source path: build/suite/test.test.js → src/suite/test.test.ts
      const relPath = relative(workdir, testFilePath);
      const sourceRelPath = relPath.replace(/\.js$/, ".ts");
      const sourcePath = resolve(sourceDir, sourceRelPath);

      const result = runTestInNode(sourcePath);

      if (result.status === "NODE_PASSED") {
        suitePassed++;
      } else if (result.status === "NODE_SKIPPED") {
        suiteSkipped++;
      } else {
        suiteFailed++;
        console.log(chalk.red(`  FAIL  ${suite.name} / ${testName}`));
        if (result.error) {
          const errorLines = result.error.split("\n").slice(0, 4);
          for (const line of errorLines) {
            console.log(chalk.gray(`    ${line}`));
          }
        }
      }
    }

    totalPassed += suitePassed;
    totalFailed += suiteFailed;
    totalSkipped += suiteSkipped;

    if (verbose) {
      printNodeSuiteStatus(suite.name, suitePassed, suiteFailed, suiteSkipped);
    }
  }

  // Summary line
  const parts: string[] = [];
  if (totalPassed > 0) parts.push(chalk.green(`${totalPassed} passed`));
  if (totalFailed > 0) parts.push(chalk.red(`${totalFailed} failed`));
  if (totalSkipped > 0) parts.push(chalk.yellow(`${totalSkipped} skipped`));
  console.log(chalk.gray(`\n    Node:  ${parts.join(" | ")}`));
}

/** Prints a per-suite summary line for Node.js validation (verbose mode). */
function printNodeSuiteStatus(name: string, passed: number, failed: number, skipped: number): void {
  const parts: string[] = [];
  if (passed > 0) parts.push(chalk.green(`${passed} passed`));
  if (failed > 0) parts.push(chalk.red(`${failed} failed`));
  if (skipped > 0) parts.push(chalk.yellow(`${skipped} skipped`));

  let icon: string;
  if (failed > 0) {
    icon = chalk.red("✗");
  } else if (skipped > 0) {
    icon = chalk.yellow("⚠");
  } else {
    icon = chalk.green("✓");
  }

  console.log(`  ${icon} ${name}: ${parts.join(", ")}`);
}
