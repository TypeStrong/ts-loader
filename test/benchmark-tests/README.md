# Benchmark Test Pack

This pack answers a different question from the comparison and execution test packs: not "is the output correct?" but "did this change make ts-loader faster or slower?" It generates a synthetic webpack project on the fly and times ts-loader compiling it, comparing two ts-loader builds (typically: this branch vs. `main`).

**This is report-only.** Nothing here fails a build - see `.github/workflows/benchmark.yml`, which posts the comparison as a PR comment and job summary rather than gating merges. That may change once we've watched real-world noise levels for a while.

## Why not reuse the comparison/execution test packs?

Their fixtures are tiny (a handful of files, 1-2 watch patches) and built for output-correctness diffing - the harness never records timing. Useful signal for "did output change", useless for "did it get slower".

## How it works

1. `generate-fixture.mts` writes a synthetic TypeScript project: a `hub` module imported by most other files, many independent `leaf` modules (imported by only a couple of files each), `mid` modules that combine a few leaves, and an entry point that imports every `mid`. Two identical copies are generated (`.benchmark/fixture-a`, `.benchmark/fixture-b`) so the two sides' watch sessions never see each other's file changes. A second pair (`fixture-a-orphans`, `fixture-b-orphans`) has the same modules but a tsconfig whose `files` lists only a `.d.ts`, so every module is an "orphan" outside the configured project - a common older ts-loader setup that takes a different code path (the synthetic orphan program). It's used for two extra typeCheck scenarios: a cold build and a hub-touch rebuild. A third pair (`fixture-a-declaration`, `fixture-b-declaration`) is the first pair with `declaration` on, so ts-loader emits a `.d.ts` per module. It's used for two more typeCheck scenarios: a cold build and a leaf-touch rebuild.
2. `scenarios.mts` provides the primitives: a cold (non-watch) build, and a watch session with a `nextCompile()` you can await after touching a file.
3. `run-side.mts` runs every iteration of one scenario for *one side* in its own Node process, so the two TypeScript + webpack instances never share a V8 heap (shared-heap GC pressure was a real source of measurement bias). It's invoked as a subprocess by `run-benchmark.mts`, never run directly.
4. `run-benchmark.mts` is the CLI entry point, run directly by Node's native TypeScript support (Node 24+, no build step). The `.mts` extension marks these as ES modules regardless of the package's own CommonJS `type`, matching how `import`/`export` is authored elsewhere in this repo. For both `transpileOnly: true` and `transpileOnly: false`, it runs:
   - **Cold build** - a fresh `webpack()` compile.
   - **Incremental rebuild, leaf touch** - touch a file with ~1-2 dependants.
   - **Incremental rebuild, hub touch** - touch the file most things depend on, to specifically exercise dependant-recheck codepaths (see `recheckAllTransitiveDependants` in `src/typeScriptApi.ts`, which uses `findTransitiveDependants` to decide which files need rechecking after a change).

   For each scenario, both sides' `run-side.mts` subprocesses are spawned and run **concurrently** (not one after the other) - this is what keeps the delta near zero when the two checkouts are identical, since any host noise (CPU contention, scheduling) hits both sides at the same wall-clock moment instead of biasing whichever side happened to run in a noisier window. Cold builds run 2 discarded warmup iterations plus several times the requested `--iterations` (see `ITERATION_MULTIPLIER` in `run-benchmark.mts`); incremental rebuilds get a much larger multiplier again, since each rebuild is only tens of ms and cheap to re-run many times to average out that much noisier measurement. The **median** of the measured iterations is reported (robust to the odd stalled one).

   Each side also has a 90s wall-clock budget per scenario (`SCENARIO_TIME_BUDGET_MS` in `run-side.mts`): once it's past that budget *and* has its warmup plus at least 2 measured iterations, it stops early and logs `stopped early after <n>/<total> iterations`. That bounds scenarios that are far more expensive per iteration than expected (e.g. a compiler that spawns a native process per instance) so they can't blow the CI job's timeout. Seeing it occasionally for cold typeCheck builds is normal - the median of the iterations that did run is still reported; it's only worth a closer look if a scenario stops after just a handful of iterations, or the two sides stop at very different counts.

## Running it

```bash
npm run build                              # build this checkout's dist/
npm run benchmark -- --root-a . --root-b . # sanity check: compares a build against itself, expect ~0% deltas

# compare against another ts-loader checkout, e.g. a git worktree of main
git worktree add ../ts-loader-main main
(cd ../ts-loader-main && npm install && npm run build)
npm run benchmark -- --root-a . --root-b ../ts-loader-main
```

`--root-a`/`--root-b` each point at a ts-loader checkout root (must contain a built `index.js`/`dist/`) - matching the `resolveLoader.alias` pattern used in `test/execution-tests/*/webpack.config.js`.

Other flags: `--files <n>` (default 300, the fixture's module count), `--warmup <n>` (default 2), `--iterations <n>` (default 10, before the per-scenario multiplier described above), `--benchmark-dir <path>` (default `.benchmark`, gitignored), `--label-a`/`--label-b <name>` (default `A`/`B` - override for more readable table headers, e.g. `--label-a "PR branch" --label-b "base branch"` as `.github/workflows/benchmark.yml` does), `--description-a`/`--description-b <text>` (default each side's path - what each side is, for the line under the table; the workflow passes the branch and commit).

Results are written to `.benchmark/benchmark-results.json` (raw samples) and `.benchmark/benchmark-results.md` (summary table), and also printed to stdout.

In CI, `.github/workflows/benchmark.yml` runs this on Ubuntu, macOS and Windows (one matrix job per OS), building the PR branch with the shared `.github/actions/build-ts-loader` action and the base branch in a sibling git worktree. The base is the commit the pull request targets, whichever branch that is on; the line under the table names both sides. A run started by hand compares against its `base` input. On Windows that action copies the checkout to `C:\source\ts-loader`, so the benchmark runs from there (base branch at `C:\source\ts-loader-base`).

## Cleaning up

Nothing here cleans up after itself automatically:

```bash
rm -rf .benchmark                                      # gitignored fixture + results, safe to delete any time
git worktree remove ../ts-loader-main                  # drop the comparison checkout
```

If `git worktree remove` refuses because of untracked/modified files left behind by `npm install`/`npm run build`, either clean those up first or pass `--force`. Once the worktree directory is gone, `git worktree list` may still show a stale entry until you run `git worktree prune`.

## Interpreting deltas

The percentage is **A relative to B** (`(a.median - b.median) / b.median`), so a positive number means side A is slower. In CI, B is the commit the pull request targets, so each pull request's percentages are against a different commit: a small one can sit on top of large gains already in its base, and the percentages of two pull requests don't compare. Nor do medians from two runs, which had different runners - only the two sides of one run do. A row gets a ⚠️ only when its delta both passes ±10% *and* clears 2x the combined sample stddev (as a % of B's median) - a flat percentage threshold alone flags noisy scenarios (e.g. cold builds on a busy CI host) on jitter rather than a real difference. It's a nudge to look closer, not a failure signal.

Under `transpileOnly: true`, hub-touch and leaf-touch should cost about the same, since `recheckAllTransitiveDependants` in `src/typeScriptApi.ts` returns immediately for transpileOnly instances, before any dependant is looked for. If those two ever diverge under transpileOnly, something has leaked into that path that shouldn't be there.
