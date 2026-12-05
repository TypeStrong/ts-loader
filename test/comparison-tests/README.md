# Comparison Test Pack

This test pack comprises a number of mini-typescript projects which, as part of the test run, are each run through webpack.  
The outputs (both compiled JavaScript and webpack compilation output) are compared against a set of expected 
outputs. These are particularly useful for testing failure cases; that is testing scenarios where you expect compilation
to fail and ensuring the failure is what you expect. For example, ensuring the presence of error messages from the TypeScript 
compiler in the output etc.

The comparison test pack can be found under `/test/comparison-tests`. The test harness uses certain conventions. All tests have their own directory under `/test/comparison-tests`, eg `/test/comparison-tests/someFeature`. Each test should have a `webpack.config.js` file which follows this general convention:

```javascript
module.exports = {
    entry: './app.ts',
    output: {
        filename: 'bundle.js'
    },
    resolve: {
        extensions: ['.ts', 'tsx', '.js']
    },
    module: {
        rules: [
            { test: /\.tsx?$/, loader: 'ts-loader' }
        ]
    }
}

```

You can run all the tests in the Comparison Test Pack with `npm run comparison-tests`. You can also go into an individual test directory and manually build a project using `npx webpack-cli` or `npx webpack-cli --watch` (webpack-cli is no longer a devDependency, so `npx` fetches it). This can be useful both when developing the test and also when fixing an issue or adding a feature.

Each test should have an `expectedOutput` directory which contains any webpack filesystem output (typically `bundle.js` and possibly `bundle.js.map`) and any console output. stdout should go in `output.txt` and stderr should go in `err.txt`.

To run all the tests use:

`npm run comparison-tests`.

If you would like to run just a single test then:

`npm run comparison-tests -- --single-test nameOfTest`

## Regenerating test data

As a convenience it is possible to regenerate the expected output from the actual output. This is useful when creating new tests and also when making a change that affects multiple existing tests. To run use:

`npm run comparison-tests -- --save-output`. 

Note that all tests will automatically pass when using this feature. You should double check the generated files to make sure
the output is indeed correct.

If you would like to regenerate a single test then combine `--save-output` with 
`--single-test` like so:

`npm run comparison-tests -- --save-output --single-test nameOfTest`

**When doing this, do make sure you get the casing of the name of the test right.  If you get it wrong you'll spend a long time wondering why tests are failing...**

## How the tests run

Each test is copied to a staging directory (`/.test/<name>`) and built there, in its own process, so the tests run several at a time: one per CPU core by default, or as many as `--concurrency <n>` says. A test's output is only printed if it fails, with the lines that differ from the expected output. In CI, the `actualOutput` of every test is uploaded as an artifact when the run fails.

A test that fails is run again, alone, up to 3 times in all. A test that only passed when run again is listed in the summary, as it may be flaky.

The dependencies the tests use (e.g. `vue` and `vue-loader`) are devDependencies of ts-loader itself: a test has no `package.json` of its own to install.

## Generated test files

A test whose files would be too large to commit can generate them. The harness copies the test's directory to a staging directory (`/.test`) and loads `webpack.config.js` from that copy, so files the config writes beside itself (under `__dirname`) land in the copy and are there before webpack runs. See `manyImports`, which writes 600 files with 288,000 imports between them.

## Watch Specific Tests

The test harness additionally supports tests which exercise watch mode, since that is such an integral part of webpack. Watch mode tests are just the as standard comparison tests.  However, after the initial compilation and comparison, a series of "patches" are applied and tested. 

The patches live in folders following the naming convention of `/patchN` starting with 0. After the initial compilation and comparison, the patches are iterated through and the files in place are replaced with any modified files in the `/patchN` directory.  After each patch application the compilation / comparison is performed once more.

For example:

Initial state:
- test/someFeature/app.ts
- test/someFeature/expectedOutput/bundle.js
- test/someFeature/expectedOutput/output.txt

patch0 is applied:
- test/someFeature/patch0/app.ts - *modified file*
- test/someFeature/expectedOutput/patch0/bundle.js - *bundle after applying patch*
- test/someFeature/expectedOutput/patch0/output.txt - *output after applying patch*

A patch can also delete a file: an empty file named `<file>.__deleted__` (e.g. `patch0/dep.ts.__deleted__`) deletes `<file>` when that patch is applied. See `deletedFileWatch` for an example.

By default the patches are built by the same compiler, watching, as rebuilds. With `"newCompilerPerPatch": true` in the test's `test.json`, each patch is built by a new compiler instead, as a new process would build it: nothing is kept from the build before but what webpack wrote to its persistent cache. See `persistentCacheErrors` for an example.

## Expected output for transpileOnly

Each test is run twice: normally, and with `transpileOnly: true`. The second run is compared with `expectedOutput-transpile` if the test has that folder, and with `expectedOutput` if it doesn't: a test only keeps a separate folder when the two outputs differ. `--save-output` looks after this, removing `expectedOutput-transpile` when it comes out the same as `expectedOutput`.

Bundles are built with `devtool: false` unless the test's `webpack.config.js` sets a `devtool`, so `bundle.js` holds each module as code that can be read and diffed.

## Per-test settings (`test.json`)

A test can have a `test.json` file in its directory. All fields are optional:

| Field | Meaning |
| --- | --- |
| `"skip": "<reason>"` | The test is skipped; see below. |
| `"minWebpack": 5` | The test is skipped on older webpack; see below. |
| `"transpileOnly": false` | The test isn't run with `transpileOnly`. Use it where that run can't do what the test checks, e.g. `transpileOnly` never watches files webpack doesn't bundle, so a patch to one triggers no rebuild. |
| `"newCompilerPerPatch": true` | Each patch is built by a new compiler; see "Watch Specific Tests". |
| `"linkLibsIntoNodeModules": true` | Before the build, the test's `lib` and `common` folders are linked into its `node_modules`. |
| `"buildLibFirst": true` | Before the build, the project in the test's `lib` folder is compiled. |
| `"sourceMapContentVaries": true` | Source maps are only checked to be valid JSON, as their content isn't the same on every run. |

## Skipped tests

To skip a test, add a `test.json` file to its directory with the reason, which is printed when the test is skipped:

```json
{
  "skip": "the TypeScript 7 API does not yet support the projectReferences option (building referenced projects)"
}
```

A `"minWebpack": 5` field skips the test on older webpack instead. These are the same rules the execution tests use (see [`test/testConfig.js`](../testConfig.js)), and `--single-test` applies them too. An invalid `test.json` fails that test.

## Flaky tests

Some of the tests in the pack are flaky.  For the most part the failures they occasionally experience are not significant.  If you want a test to be allowed to fail without failing the overall build whilst still seeing the output then place a file with the name `_FLAKY_` in the root of that particular test.

## Debugging

See [CONTRIBUTING.md](../../CONTRIBUTING.md#debugging).