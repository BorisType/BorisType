# @boristype/ws-version

## 0.1.0-alpha.4

### Patch Changes

- 75d5b2c: Require semver 7.8.6 or later in the 7.x series to include the fix for excessive backtracking in range parsing. Version conversion rules are unchanged.

## 0.1.0-alpha.3

### Patch Changes

- Publish the coordinated alpha package set through per-package GitHub Actions
  trusted publishers, retaining independent versions and the existing CLI/runtime/
  ESLint fixed group. Include the accumulated compiler, CLI and transport changes
  prepared in the preceding release checkpoint. Exclude compiled ESLint tests from
  the npm archive and include the runtime README with its deployment and memory
  limitations. Runtime behavior is unchanged by this release preparation.
