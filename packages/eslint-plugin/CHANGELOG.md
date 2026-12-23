# @boristype/eslint-plugin

## 0.2.0-alpha.1

No changes in this release.

## 0.2.0-alpha.0

No changes in this release.

## 0.1.0-alpha.17

No changes in this release.

## 0.1.0-alpha.16

No changes in this release.

## 0.1.0-alpha.15

No changes in this release.

## 0.1.0-alpha.14

No changes in this release.

## 0.1.0-alpha.13

No changes in this release.

## 0.1.0-alpha.12

No changes in this release.

## 0.1.0-alpha.11

No changes in this release.

## 0.1.0-alpha.10

No changes in this release.

## 0.1.0-alpha.9

No changes in this release.

## 0.1.0-alpha.8

### Patch Changes

- Publish the coordinated alpha package set through per-package GitHub Actions
  trusted publishers, retaining independent versions and the existing CLI/runtime/
  ESLint fixed group. Include the accumulated compiler, CLI and transport changes
  prepared in the preceding release checkpoint. Exclude compiled ESLint tests from
  the npm archive and include the runtime README with its deployment and memory
  limitations. Runtime behavior is unchanged by this release preparation.

## 0.1.0-alpha.7

### Patch Changes

- 3c71b9c: Support synchronous labelled break/continue and replace try/finally throw
  sentinels with structured abrupt completions. Preserve lexical catch bindings,
  captured per-entry values, source target identity and finalizer overrides.
  Reject unsupported catch patterns and Annex B labelled functions explicitly.
  Normalize comma-operator for updates before completion lowering to avoid the
  reported C-runtime hang, preserving continue/finalizer/update ordering without
  helper calls. Reject unsafe surviving update headers in the emitter.
  Remove the deprecated legacy try/finally jump rule from the recommended preset.

  Custom IR pass consumers must now supply the shared collision-safe
  `PassContext.bindings` from scope analysis/lowering. Run `forUpdateDesugarPass`
  before `abruptCompletionDesugarPass` (including its deprecated
  `tryFinallyDesugarPass` alias); `runPasses` now enforces this dependency.
  Invalid control targets report individual positional BT90018 diagnostics rather
  than a generic pass failure. The pass manager stops after newly reported errors.
  Fix recursive collector traversal through labelled bodies and the indentation
  of standalone emitted blocks. The comma predicate now lives in shared IR
  utilities; its previous pass-module export remains as a deprecated re-export.
