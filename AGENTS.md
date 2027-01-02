# AGENTS.md

ts-loader is a TypeScript loader for webpack, enabling webpack to compile `.ts` and `.tsx` files via the TypeScript compiler.

## Package manager

Use `npm` (not yarn or pnpm).

## Style

Prefer function declarations for named functions, especially reusable helpers. Use `function name(...) {}` instead of `const name = (...) => {}` when the function needs a name, as this is generally preferred for readability and consistency.

Prefer `interface` over `type` for object shapes when possible, as interfaces have better performance and tooling support in TypeScript.

## Comments

Prefer a name that says what a variable or function is for over a comment above it that says so: rename first, and comment only what a name can't carry. Comment in `src/` only where it is necessary: the non-obvious _why_ that the code can't show (a Windows-only path quirk, an undocumented API behavior, a deliberate divergence from classic ts-loader). Keep it as short as it can be.

Don't delete an existing comment that records a hard-won finding; shorten it instead.

## Key commands

Note: the test scripts don't clean anything first. The comparison tests only write to `.test/`, and the execution tests to a temporary folder (plus `node_modules` in the `pnpm` test). `npm run clean` removes git-ignored files from both test directories.

```bash
npm run build                  # compile src/ → dist/ (tsc --project "./src")
npm run lint                   # type-check src/ + oxlint
npm run check:comparison-tests # type-check the comparison test harness scripts
npm run check:execution-tests  # type-check the execution test harness scripts (and test/run-tests.js)
npm run check:benchmark-tests  # type-check the benchmark scripts
npm test                       # full test suite (comparison + execution tests)
npm run comparison-tests       # fast subset: compare webpack output against snapshots
npm run execution-tests        # build each test's specs for Node and run them with Jasmine
npm run benchmark              # compare this build's compile speed against another ts-loader checkout
```

The lint workflow runs `npm run lint` and all three `check:` scripts.

To run a single test:

```bash
npm run comparison-tests -- --single-test <testName>
npm run execution-tests  -- --single-test <testName> --watch
```

## Comparison tests (`test/comparison-tests/`)

Each sub-directory is a mini webpack project. The harness compiles it and diffs the output against `expectedOutput/` snapshots (`bundle.js`, `output.txt`, `err.txt`). These are especially useful for failure cases — asserting that the right compiler errors appear.

Full docs: [`test/comparison-tests/README.md`](test/comparison-tests/README.md)

**Watch-mode tests** apply a series of patches (`patch0/`, `patch1/`, …) after the initial build, re-compiling and re-comparing after each one.

**Per-test settings** live in the test's `test.json` (never in the harness by test name): `skip`, `minWebpack`, `transpileOnly: false`, `newCompilerPerPatch`, and a few others listed in the README.

**transpileOnly snapshots**: a test only has an `expectedOutput-transpile` folder if that output differs from `expectedOutput`; `--save-output` removes it when they are the same.

**Skipped tests**: a `test.json` in the test directory with `"skip": "<reason>"` skips it (the same rules as the execution tests, from `test/testConfig.js`).

**Running**: tests run several at a time, each in its own process; only a failing test's output is printed, with a diff against the snapshot. A failing test is retried alone (3 attempts in all) and listed in the summary if it only passed on a retry; with `--single-test` it runs once. In CI a failed run uploads every test's `actualOutput` as an artifact (`comparison-tests-actual-output-<os>`).

```bash
npm run comparison-tests                                       # all tests
npm run comparison-tests -- --single-test <name>               # one test
npm run comparison-tests -- --concurrency <n>                  # n tests at a time (default: one per CPU core)
npm run comparison-tests -- --save-output                      # regenerate all snapshots
npm run comparison-tests -- --save-output --single-test <name> # regenerate one snapshot
```

> Note: test name casing must be exact when using `--single-test`.

### Test probe workflow

`.github/workflows/test-probe.yml` (registered on `main`, so dispatchable against any branch/ref) runs just the comparison tests via `workflow_dispatch` on Ubuntu, macOS, and/or Windows — much faster than the full CI run from `ci.yml` (which also runs the full Node/TS/webpack execution-test matrix). Use it to iterate on a failing test, or an OS-specific failure, without asking a human to relay CI output.

It calls `comparison-tests.yml`, the same reusable workflow `ci.yml` runs: one job with an OS matrix, narrowed by the `os` input — defaults to `all`; pass `ubuntu-latest`, `macos-latest`, or `windows-latest` to run just one. Its install/build steps (including, on Windows, copying the checkout to `C:\source\ts-loader` so the comparison tests' path normalisation sees a consistent location) come from the composite action `.github/actions/build-ts-loader/action.yml`, which every workflow that builds ts-loader uses (`comparison-tests.yml`, `execution-tests.yml`, `lint.yml`, `benchmark.yml`, `release.yml`) — edit that action, not each workflow, if the build steps themselves need to change. The execution tests pass it `windows-source-copy: false`, as they don't depend on the checkout's path. On Windows the action also caches `node_modules` itself (keyed on `package-lock.json`), as `npm ci` there takes over a minute even with npm's cache; a job only saves that cache if it passes `save-node-modules-cache: true`, which one job per cache does, so that jobs running together don't all try to save it.

Requires `gh` CLI authenticated with the `workflow` scope (`gh auth login`, then `gh auth refresh -s workflow` if `gh auth status` doesn't already list `workflow` — both scopes need a human to complete the browser device-flow prompt, they can't be scripted).

```bash
# trigger — omit single_test/match_test to run the full comparison-test suite;
# omit os (or pass os=all) to run on every platform
gh workflow run test-probe.yml --repo TypeStrong/ts-loader \
  --ref <branch> -f os=windows-latest -f single_test=<name>            # one test, Windows only
gh workflow run test-probe.yml --repo TypeStrong/ts-loader \
  --ref <branch> -f match_test='^(testA|testB)$'                       # several, by regex, all OSes

# the trigger command prints the run URL directly - grab the numeric id from it, then:
gh run watch <run-id> --repo TypeStrong/ts-loader --exit-status   # blocks until done

# `gh run watch` can itself fail on a transient network blip even when the run
# succeeded - always verify conclusion this way rather than trusting its exit code
gh run view <run-id> --repo TypeStrong/ts-loader --json status,conclusion

gh run view <run-id> --repo TypeStrong/ts-loader --log-failed    # full failure log text
```

## Execution tests (`test/execution-tests/`)

Each sub-directory is a mini webpack project with a Jasmine test suite. The harness builds the project's spec files (`*.tests.ts`, `*.tests.tsx`, `*.tests.js`) for Node and **runs the compiled code** with Jasmine — useful for asserting correct runtime behaviour. These are matrix-tested in CI across multiple Node and TypeScript versions (see `.github/workflows/execution-tests.yml` for the current matrix).

Full docs: [`test/execution-tests/README.md`](test/execution-tests/README.md)

**Running**: suites run several at a time, each in its own process; only a failing suite's output is printed. A test with specs is two suites: as it is, and with `transpileOnly` on (`<name> (transpileOnly)`). A test's `webpack.config.js` only supplies `mode`, `module`, `resolve` and `resolveLoader`; it needs no `entry` or `output`.

A test's `test.json` sets when it runs (see `test/testConfig.js`, shared with the comparison tests): `"minWebpack": 5` skips it on older webpack, and `"skip": "<reason>"` always skips it.

**Tests of errors**: a test with an `expectedErrors.json` (and no spec files) passes if its build, with its own `webpack.config.js`, reports exactly the errors listed there. Each is given by TypeScript error code, file, line and column, or by text its message contains (for ts-loader's and webpack's own errors), not by webpack's printed output, so the same file holds for every webpack and TypeScript version in the matrix. `"transpileOnly": { "errors": [...] }` lists what that mode reports when it differs. A failing test prints the build's errors in the file's own form, to copy from. Use the comparison tests for how an error is formatted, or for watch mode.

**Dependencies**: the packages the tests use (`jasmine`, `@types/jasmine`, Babel 7, `babel-loader` 8, `react`, `react-dom`, `tslib`) are devDependencies in the root `package.json`; a test has no `package.json` and nothing is installed at test time. A test that needs a package in its own `node_modules` has a small stand-in package there, tracked in git (`git add -f`). The exception is the `pnpm` test: `pnpm install` runs in it first, using the `pnpm` devDependency.

Every `webpack.config.js` in this pack must include this alias so the local ts-loader is resolved:

```js
// for test harness purposes only
module.exports.resolveLoader = {
  alias: { 'ts-loader': path.join(__dirname, '../../../index.js') },
};
```

```bash
npm run execution-tests                                 # all tests
npm run execution-tests -- --single-test <name>         # one test
npm run execution-tests -- --match-test '<regex>'       # the tests whose names match
npm run execution-tests -- --concurrency <n>            # n suites at a time (default: one per CPU core)
npm run execution-tests -- --single-test <name> --watch # rebuild and re-run on changes
```

## Testing on Windows CI

macOS/Linux passing locally does **not** mean Windows passes — this codebase has repeatedly had Windows-only comparison-test failures with no macOS/Linux equivalent. The recurring root cause: `src/typeScriptApi.ts` calls into the TypeScript API (`typescript/sync`), whose `program.getSourceFileNames()`/`getConfigFileNames()`/internal lookups return forward-slash-normalized paths on every OS (the long-standing TS compiler convention), while Node's own `path.resolve`/`path.join`/`path.normalize` return OS-native (backslash on Windows) paths. Any place that builds a path with Node's `path` module and then compares it against, or hands it to, something expecting the API's own spelling — a name the API returned, or webpack's `addDependency`/`addBuildDependency` (which rejects non-native absolute paths) — silently breaks on Windows only. When investigating a new Windows-only failure, check for this pattern first (in `src/typeScriptApi.ts`, and in `src/recheck.ts`, `src/cacheRestore.ts`, `src/projectConfig.ts`, `src/moduleDependencies.ts`, `src/programInfo.ts`, `src/transpileOnly.ts` and `src/projectDirectories.ts`, which were split from it, search for a `path.resolve`/`path.join`/`path.normalize` result, or a raw file name, that is compared or looked up without going through `resolvedFilePathCache`). Sets and maps of files are keyed by the `FilePath` that `resolvedFilePathCache` returns, which is the same for both spellings.

To run the comparison tests on Windows without waiting for the full CI run, use the [test probe workflow](#test-probe-workflow) with `-f os=windows-latest`.

## Benchmark tests (`test/benchmark-tests/`)

Answers "did this get faster or slower?", not "is the output correct?" - the comparison/execution packs never record timing, so this is a separate harness. It generates a synthetic project on the fly and times ts-loader compiling it (cold build, and incremental rebuild after touching a low-fan-out vs. high-fan-out file, under both `transpileOnly: true`/`false`, plus a cold build and high-fan-out rebuild of an all-orphan-files variant, and a cold build and low-fan-out rebuild with `declaration` on), comparing two ts-loader checkouts (this build vs. another, e.g. `main`), each in its own process but run concurrently so host noise hits both sides equally and the relative numbers stay meaningful on noisy CI hosts.

Full docs: [`test/benchmark-tests/README.md`](test/benchmark-tests/README.md)

**Report-only**: `.github/workflows/benchmark.yml` posts results as a PR comment/job summary on every PR; it does not fail the build.

```bash
npm run benchmark -- --root-a . --root-b .                 # sanity check against itself, expect ~0% deltas
npm run benchmark -- --root-a . --root-b ../ts-loader-main # compare against another built checkout
```

Always add or update tests when fixing bugs or adding features — see [CONTRIBUTING.md](CONTRIBUTING.md).

**Extend a test before adding one.** Every test is built on each run, twice (as it is, and with `transpileOnly`), on every operating system or across the version matrix, so a new test directory has to earn its place. Before adding one, look for an existing test of the same option, mode and files, and extend it if it can hold the new case and would still say what broke when it fails: another patch in a watch test, another file or error in an errors test, another spec file in an execution test. Add a new test only when no existing one can hold the case (it needs its own loader options, `tsconfig.json` or `test.json`, or it would bury what an existing test is for), and say in the PR which tests you looked at. The `/prune-tests` skill (`.claude/skills/prune-tests/SKILL.md`) removes and merges tests that have become redundant; it is run from time to time, by hand, not as part of each change.
