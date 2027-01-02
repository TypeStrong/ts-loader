---
name: prune-tests
description: Find tests in the comparison and execution packs that protect nothing another test doesn't already protect, prove it, remove or merge them, and open a pull request that explains each one, so the packs stay as small as they can be without losing coverage.
argument-hint: '[scope: a pack, a test-name regex, or an area such as "vue" or "persistent cache"]'
disable-model-invocation: true
---

# Prune tests

Scope:

$ARGUMENTS

If no scope was given above, the scope is both packs:
`test/comparison-tests/` and `test/execution-tests/`.

We want tests and we value them. What we don't want is a bloated pack: every
test is built on each run, twice (as it is, and with `transpileOnly`), on
three operating systems or across the Node/TypeScript/webpack matrix, and
every snapshot has to be read again whenever output changes. A test earns
that cost by failing when something breaks that no other test would catch.
This skill finds the tests that don't, and removes or merges them.

The aim is the same protection from fewer tests. It is not fewer tests. If
in doubt about a test, keep it.

Read AGENTS.md and the two packs' READMEs first: they say how the packs run,
what a test's `test.json` can set, and how snapshots are regenerated.

## What a test protects

Before judging a test, write down, in one sentence, the behaviour of
ts-loader that would have to break for it to fail. Find it from:

- the test's files: its `webpack.config.js` (loader options), `tsconfig.json`,
  `test.json`, its patches, and what is distinctive in its expected output
  (an error, a warning, a missing or extra module, a rebuild that did or
  didn't happen);
- the commit that added it, and the source it changed:
  `git log --diff-filter=A --format='%h %s' -- test/<pack>/<name>`. A test
  added with a fix is that fix's regression test, and the fix says what it
  protects. Two things make that commit the wrong one: a shallow clone,
  where the oldest commit seems to add everything (check with
  `git rev-parse --is-shallow-repository`, deepen it with
  `git fetch --unshallow origin`), and a commit that moved or rewrote the
  whole pack. If the commit touches
  many tests it says nothing about this one: go by the files.

A test whose sentence you can't write is not a candidate yet: find out more,
or leave it.

## Candidates

**To remove**: a test whose sentence is also true, in full, of another test
that stays. Typical cases:

- The same project and options as another test, with a difference the loader
  never sees (file names, a comment, code that compiles to the same thing).
  Code that differs in the errors it has is not such a difference: two
  errors of the same kind can reach the output by different routes.
- A test that is a strict prefix of another: the same files and options,
  where the other goes on to do more (a test with patches whose initial build
  is the whole of a test without any, and which runs with the same settings;
  the harness builds both with `compiler.watch`).
- A test of an option or a code path that no longer exists in `src/`.
- A test that can only fail if webpack or TypeScript breaks, not ts-loader:
  its sentence names no code in `src/`.

**To merge**: tests of the same behaviour under variations that one project
can hold together, where each would still fail in a way that names the
variation. Typical cases:

- Several error cases with the same config, which one project can report in
  one build (more files, more errors in `output.txt` or
  `expectedErrors.json`).
- Watch tests of the same files and options whose patches can run one after
  another as `patch0`, `patch1`, … of one test, where no patch depends on
  state that an earlier one would destroy.
- Execution tests whose specs can live as several spec files of one project
  with one config.

**Not redundant**, however alike they look:

- Tests that differ in a loader option, a `tsconfig.json` setting or a
  `test.json` field: those are different code paths.
- A watch test and a `newCompilerPerPatch` (persistent cache) test of the
  same scenario. What ts-loader keeps between builds and what it keeps
  between processes are different code, and where most of its bugs have
  been.
- The same scenario in both packs. The execution pack runs it across the
  version matrix and runs the output; the comparison pack pins how errors
  are formatted and covers watch mode. Remove one side only if it checks
  nothing its pack is for.
- A test named for an issue (`issue71`, `babel-issue92`), or added by a `fix:`
  commit, unless you prove the fix is still caught without it (below).
- A test that exists for a path spelling, a symlink or a linked package:
  these are the Windows-only failures AGENTS.md describes, and no Linux run
  shows what they protect.

Don't merge where the result would be one test of unrelated things, or where
a failure of the merged test would no longer say what broke. A merge that
saves a build but costs an hour the next time it fails is a bad trade.

## Prove it

Looking alike is a reason to investigate, not to delete. For each candidate,
show that what it protects is still protected once it is gone:

1. Break the behaviour from its sentence in `src/` (revert the hunk of the
   fix that added the test, invert the condition, drop the call) and run
   `npm run build`. The break must compile without errors (an unused
   variable is one), so that you know `dist/` holds it.
2. Run the candidate alone. It must fail. If it passes, you have the wrong
   behaviour or the test protects nothing; find out which before going on.
3. Run the test you named as protecting the same thing. It must fail, and
   for the same reason, not by accident: read its diff. That other tests in
   the pack fail on the break proves nothing unless their sentence is the
   candidate's too. For a merge, build the merged test first (see "Make the
   change"), with `src/` as it was, and it is the merged test that must
   fail, once for each test that went into it.
4. Restore `src/` (`git checkout -- src`), rebuild, and check
   `git status` shows no change under `src/`.

If the named test passes in step 3, the candidate is not redundant, however
alike the two look: the same error can reach the output by more than one
route through `src/`. Keep it, or, if it is a merge, fix the merged test
until it does fail.

Step 1 may be skipped only where the redundancy can be read off the files
with no judgement: the candidate's files, options and settings are the same
as the surviving test's apart from names, and its expected output is
contained in the other's. Say in the report which removals were decided this
way.

A test of something that is no longer in `src/`, or one that only webpack or
TypeScript could fail, has nothing of its own to break in step 1. Prove those
the other way round:

- For the first kind, show that nothing in `src/` reads the option or
  reaches the code path: search for it, and say what you searched for.
- For the second kind, name a surviving test that sends the loader down the
  same path: the same loader options, the same `tsconfig.json` settings that
  ts-loader reads, and the same `test.json`. What the candidate has beyond
  that (the code it compiles, a webpack feature) must be something ts-loader
  passes through without looking at, so its expected output can hold no
  error or warning that ts-loader reports.

If you find code in `src/` that only the candidate reaches, it is an
ordinary candidate: go back to step 1.

The proof runs on this machine only: one operating system, and one version
each of Node.js, TypeScript and webpack. Say so in the report, and treat a
test whose sentence names a platform or a version as not proved by it.

Never leave `src/` changed. Nothing under `src/` is part of this skill's
diff.

## Make the change

- Work on the branch this session was told to use; if it was told none, make
  one. Either way, start it from the latest `main`.
- Remove a test by deleting its directory. Then search for its name
  (`grep -rn "<name>" --include='*.md' --include='*.js' --include='*.ts' --include='*.yml' . --exclude-dir=node_modules --exclude-dir=.test`):
  READMEs point at tests as examples, and a harness or workflow may name
  one. Point each reference at a test that still shows the same thing.
- Merge into the test whose name best says what the merged test covers, or
  rename it so that it does. Keep anything the removed test recorded that the
  files alone don't show (a comment on why a patch is there, an issue
  number).
- Regenerate a merged comparison test's snapshots with
  `npm run comparison-tests -- --save-output --single-test <name>`, then
  read every regenerated file. Each assertion of the tests that went into it
  must be visible in the new snapshots. A snapshot you haven't read is not a
  test.
- One commit per removal or merge group, with a message that says which test
  still covers it: `test: remove <name>, covered by <other>`,
  `test: merge <a> and <b> into <c>`. Each can then be reverted alone.
- Keep one run reviewable: at most about ten removals or merges. List the
  candidates that are left in the report, for the next run.

Then run what CI runs on the change: both packs in full
(`npm test`), and `npm run check:comparison-tests` and
`npm run check:execution-tests` if a harness file changed. The packs must be
green with nothing skipped that wasn't skipped before.

## Open the pull request

Running this skill is my explicit request to open a pull request for what it
changed. It is not a request to merge it: landing is mine.

- If nothing was removed or merged, open no pull request: give me the report
  and stop.
- Push with `git push -u origin <branch>`, and open the PR against `main`
  with a conventional-commit title that gives the size of the change:
  `test: remove <n> redundant tests and merge <m>`, leaving out the half
  that didn't happen. A test-only change needs no `CHANGELOG.md` entry.
- The description is for a reviewer who has to be sure no protection was
  lost, without repeating the work. Write it so that each removal can be
  checked on its own:
  - first, one paragraph: how many tests each pack had and has, and that
    nothing under `src/` or the harnesses changed;
  - then a table with a row per removed or merged test: the test, what it
    protected (its sentence), the test that protects that now, and the
    proof (the break made in `src/` and the test that failed on it, or
    "read off the files" with what was compared), and that the proof was
    run on one platform and one set of versions;
  - for each merge, where each assertion of the original tests is now found
    in the merged test's snapshots or specs;
  - the tests examined and kept, each with what it alone protects;
  - what was run, and its result.
- If this session can subscribe to the PR's activity, do so, so that CI
  results arrive on their own. If not, check CI with `gh` after each push.
  Fix a red build: a pack that is green here can fail on Windows or on
  another TypeScript or webpack version. If a removal or merge is the cause
  and the fix isn't plain, revert that commit and say so in the PR and the
  report.
- Never approve, merge, enable auto-merge, or force-push.

## Rules that hold throughout

- Never remove a test because it is failing, flaky, slow or hard to
  understand. Those are different problems; put them in the report.
- Never loosen a test to make a merge fit: no dropped assertion, no new
  `"skip"`, no `"transpileOnly": false` that the originals didn't have, no
  `sourceMapContentVaries`.
- Don't change `src/`, the harnesses, or tests outside the scope. Something
  else worth fixing goes in the report.
- Don't add tests here, except the merged test that replaces the ones it was
  made from. A gap in coverage that you notice goes in the report.
- Ask nothing along the way. Where a call is close, keep the test and list
  it.

## Report

One message, at the end:

- **PR**: the link, or that none was opened because nothing was redundant.
- **Before and after**: the number of tests in each pack.
- **Removed**: each test, the sentence for what it protected, the test that
  still protects it, and how that was proved (which break in `src/`, which
  test failed), or that it was read off the files.
- **Merged**: which tests became which, and the same proof.
- **Kept after a close look**: candidates that turned out not to be
  redundant, and what each alone protects. This is worth as much as the
  removals: it is what the pack is for.
- **Left for another run**: candidates not yet examined.
- **Noticed**: tests that protect nothing because they can't fail, gaps in
  coverage, flaky or slow tests, and anything else that is mine to decide.
- **What was run**, and its result.
