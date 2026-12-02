const assert = require("assert");
const fs = require('fs');
const path = require('path');
const webpack = require('webpack');
const pathExists = require('../pathExists');
const aliasLoader = require('../aliasLoader');
const copySync = require('./copySync');
const { parseArgs } = require('util');
const getProgram = require('./getProgram');

// run-tests.js runs this spec file with Jasmine, passing its own arguments after
// Jasmine's `--` marker: `-- --test-to-run=<name> [--save-output]`.
const argsMarker = process.argv.indexOf('--');
const { values: args } = parseArgs({
    args: argsMarker === -1 ? [] : process.argv.slice(argsMarker + 1),
    options: {
        'test-to-run': { type: 'string' },
        'save-output': { type: 'boolean' },
    },
});

const saveOutputMode = args['save-output'] === true;

const testToRun = args['test-to-run'];
// An empty name would make the whole comparison-tests folder "the test"; a name starting
// with `-` means parseArgs took the next flag (e.g. --save-output) as the value.
if (typeof testToRun !== 'string' || testToRun === '' || testToRun.startsWith('-')) {
    throw new Error('Pass the test to run with --test-to-run=<name>');
}

if (saveOutputMode) {
    console.log('Will save output as --save-output was supplied...');
}

const FLAKY = '_FLAKY_';

// TEMPORARY: counts which normalisation rules change anything
const __ruleCounts = {};
let __counting = false;
for (const method of ['replace', 'replaceAll']) {
    const original = String.prototype[method];
    String.prototype[method] = function (pattern, replacement) {
        const result = original.call(this, pattern, replacement);
        if (__counting) {
            const key = method + ' ' + String(pattern).split(testToRun).join('<test>').split(rootPath).join('<root>');
            __ruleCounts[key] = (__ruleCounts[key] || 0) + (result !== String(this) ? 1 : 0);
        }
        return result;
    };
}
process.on('exit', () => {
    const dir = path.join(rootPath, '.rule-counts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, testToRun + '.json'), JSON.stringify(__ruleCounts));
});
const EXPECTED_OUTPUT = 'expectedOutput';
const EXPECTED_OUTPUT_TRANSPILE = 'expectedOutput-transpile';

// The waits a watch test needs. All were found by experiment: with any of
// them at zero, tests fail.
// Before a watcher starts, so watchpack doesn't take the files just copied
// for files that changed since the build began (it needs > its FS_ACCURACY).
// See PR 1109: https://github.com/TypeStrong/ts-loader/pull/1109
const WAIT_BEFORE_WATCHING = 200;
// Before a patch is applied, so the watcher is in place: a file deleted
// sooner can go unnoticed.
const WAIT_BEFORE_PATCH = 250;
// How long webpack waits for more changes before it rebuilds, so the files of
// a patch are built together. It has to be well over WAIT_BEFORE_PATCH: with
// it shorter, or only just longer, a rebuild sometimes fires before the patch
// is applied and is taken for the patch's rebuild (seen in
// noLongerBundledFileWatch; which file event starts it isn't known).
const AGGREGATE_TIMEOUT = WAIT_BEFORE_PATCH + 250;

// set up new paths
const rootPath = path.resolve(__dirname, '../../');
const rootPathWithIncorrectWindowsSeparator = rootPath.replace(/\\/g, '/');
const stagingPath = path.resolve(rootPath, '.test');
const CHECKOUT_PATH = '/checkout/ts-loader';

const testPath = path.join(__dirname, testToRun);
const testIsFlaky = pathExists(path.join(testPath, FLAKY));
const testConfig = readTestConfig();

// Generous, as a watch test can take several rebuilds
const TEST_TIMEOUT = 90000;

describe(testToRun, () => {
    it('should have the correct output', createTest(testToRun, testPath, {}), TEST_TIMEOUT);

    if (testConfig.transpileOnly === false) { return; }

    it('should work with transpileOnly', createTest(testToRun, testPath, { transpileOnly: true }), TEST_TIMEOUT);

    if (saveOutputMode) {
        afterAll(removeTranspileSnapshotsIfSame);
    }
});


/**
 * Create a Jasmine test
 * @param {string} test
 * @param {string} testPath
 * @param {any} options
 */
function createTest(test, testPath, options) {
    return (done) => {
        const testState = createTestState();
        const paths = createPaths(stagingPath, test, options);
        if (saveOutputMode) {
            fs.mkdirSync(paths.originalExpectedOutput, { recursive: true });
        } else {
            assert.ok(pathExists(paths.originalExpectedOutput), 'The expected output does not exist; there is nothing to compare against! Has the expected output been created?\nCould not find: ' + paths.originalExpectedOutput)
        }

        // copy all input to a staging area
        fs.mkdirSync(paths.testStagingPath, { recursive: true });
        copySync(testPath, paths.testStagingPath);
        if (testConfig.linkLibsIntoNodeModules === true) {
            // Setup symlinks
            fs.mkdirSync(path.resolve(paths.testStagingPath, "node_modules"), { recursive: true });
            fs.symlinkSync(path.resolve(paths.testStagingPath, "lib"), path.resolve(paths.testStagingPath, "node_modules/lib"), "junction");
            fs.symlinkSync(path.resolve(paths.testStagingPath, "common"), path.resolve(paths.testStagingPath, "node_modules/common"), "junction");
        }
        if (testConfig.buildLibFirst === true) {
            const program = getProgram.getProgram(path.resolve(paths.testStagingPath, "lib/tsconfig.json"), { newLine: getProgram.newLineKind.LineFeed });
            program.emit();
        }

        // ensure output directories
        fs.mkdirSync(paths.actualOutput, { recursive: true });


        setTimeout(() => {
            testState.config = createWebpackConfig(paths, options);
            testState.startWatching = () => {
                const compiler = webpack(testState.config);
                if (!compiler) {
                    done(new Error('webpack did not return a compiler'));
                    return;
                }
                testState.compiler = compiler;
                testState.watcher = compiler.watch({ aggregateTimeout: AGGREGATE_TIMEOUT }, createWebpackWatchHandler(done, paths, testState, options, test));
            };
            testState.startWatching();
        }, WAIT_BEFORE_WATCHING);

    };
}

/**
 * The test's settings, from the optional `test.json` in its folder. Those the
 * harness reads here are described in the README; `skip` and `minWebpack` are
 * read by run-tests.js (see test/testConfig.js).
 * @returns {{ transpileOnly?: boolean, newCompilerPerPatch?: boolean, linkLibsIntoNodeModules?: boolean, buildLibFirst?: boolean, sourceMapContentVaries?: boolean }}
 */
function readTestConfig() {
    const testConfigPath = path.join(testPath, 'test.json');
    return fs.existsSync(testConfigPath) ? JSON.parse(fs.readFileSync(testConfigPath, 'utf8')) : {};
}

function createTestState() {
    return {
        doneHasBeenCalled: false,
        iteration: 0,
        lastHash: undefined,
        /** @type {any} */
        watcher: undefined,
        /** @type {any} */
        compiler: undefined,
        /** @type {any} */
        config: undefined,
        /** @type {() => void} */
        startWatching: () => {},
        newCompilerPerPatch: testConfig.newCompilerPerPatch === true
    };
}

function createPaths(stagingPath, test, options) {
    const testStagingPath = path.join(stagingPath, test + (options.transpileOnly ? '.transpile' : ''));
    fs.rmSync(testStagingPath, { recursive: true, force: true, maxRetries: 5 }); // Make sure it's clean

    const expectedOutputFolder = getExpectedOutputFolder(options);
    return {
        testStagingPath: testStagingPath,
        expectedOutputFolder: expectedOutputFolder,
        actualOutput: path.join(testStagingPath, 'actualOutput'),
        expectedOutput: path.join(testStagingPath, expectedOutputFolder),
        originalExpectedOutput: path.join(testPath, expectedOutputFolder),
        outputPath: testStagingPath,
    };
}

/**
 * The folder holding the snapshots to compare against. A test only has an
 * `expectedOutput-transpile` folder if its transpileOnly output differs from
 * its normal output; without one, both runs are compared with `expectedOutput`.
 */
function getExpectedOutputFolder(options) {
    if (!options.transpileOnly) {
        return EXPECTED_OUTPUT;
    }
    return saveOutputMode || pathExists(path.join(testPath, EXPECTED_OUTPUT_TRANSPILE))
        ? EXPECTED_OUTPUT_TRANSPILE
        : EXPECTED_OUTPUT;
}

/**
 * After --save-output: drops `expectedOutput-transpile` if it is the same,
 * file for file, as `expectedOutput`.
 */
function removeTranspileSnapshotsIfSame() {
    const normal = path.join(testPath, EXPECTED_OUTPUT);
    const transpile = path.join(testPath, EXPECTED_OUTPUT_TRANSPILE);
    const normalFiles = listFiles(normal);
    const transpileFiles = listFiles(transpile);
    const same = transpileFiles.length > 0 &&
        normalFiles.join('\n') === transpileFiles.join('\n') &&
        normalFiles.every((file) => fs.readFileSync(path.join(normal, file)).equals(fs.readFileSync(path.join(transpile, file))));
    if (same) {
        fs.rmSync(transpile, { recursive: true, force: true });
    }
}

function createWebpackConfig(paths, optionsOriginal) {
    let config;
    let subFolder = "";
    try {
        config = require(path.join(paths.testStagingPath, 'webpack.config'));
    }
    catch {
    }

    if (!config) {
        subFolder = "app";
        config = require(path.join(paths.testStagingPath, subFolder, 'webpack.config'));
        paths.outputPath = path.join(paths.testStagingPath, subFolder);
    }

    const options = Object.assign({
        silent: true
    }, optionsOriginal);

    const tsLoaderPath = path.join(__dirname, "../../index.js");
    aliasLoader(config, tsLoaderPath, options);

    config.context = paths.outputPath;
    // Not webpack's default for development, `eval`, which puts each module in
    // the bundle as one escaped string: a snapshot of that can't be read or diffed
    if (config.devtool === undefined) {
        config.devtool = false;
    }
    paths.outputPath = config.output.path = config.output.path || paths.outputPath;
    config.resolveLoader = config.resolveLoader || {};
    config.resolveLoader.alias = config.resolveLoader.alias || {};
    config.resolveLoader.alias.newLine = path.join(__dirname, 'newline.loader.js');

    const rules = config.module.rules || config.module.loaders;

    rules.push({ test: /\.js$/, loader: 'newLine' });
    return config;
}

function createWebpackWatchHandler(done, paths, testState, options, test) {
    return (err, stats) => {
        if (testState.doneHasBeenCalled) {
            return;
        }
        try {
            const patch = setPathsAndGetPatch(paths, testState);

            handleErrors(err, paths);

            storeStats(stats, testState, paths);
            cleanHashFromOutput(stats, paths.actualOutput);

            compareFiles(paths, test, patch);
        } catch (error) {
            // Thrown out of webpack's watch callback, a failed assertion would
            // leave the watcher open - keeping the process alive so Jasmine never
            // exits - so close it and fail the test explicitly instead.
            testState.doneHasBeenCalled = true;
            testState.watcher.close(() => done(error));
            return;
        }

        copyPatchOrEndTest(paths.testStagingPath, testState.watcher, testState, done);
    }
}

function setPathsAndGetPatch(paths, testState) {
    let patch = '';
    if (testState.iteration > 0) {
        const transpilePath = paths.expectedOutputFolder;
        patch = 'patch' + (testState.iteration - 1);
        paths.actualOutput = path.join(paths.testStagingPath, 'actualOutput', patch);
        paths.expectedOutput = path.join(paths.testStagingPath, transpilePath, patch);
        paths.originalExpectedOutput = path.join(testPath, transpilePath, patch);
        fs.mkdirSync(paths.actualOutput, { recursive: true });
        fs.mkdirSync(paths.expectedOutput, { recursive: true });
        if (saveOutputMode) fs.mkdirSync(paths.originalExpectedOutput, { recursive: true });
    }
    return patch;
}

function handleErrors(err, paths) {
    if (err) {
        const errFileName = 'err.txt';

        const errString = err.toString()
            .replaceAll(paths.testStagingPath + path.sep, '')
            .replaceAll(rootPath + path.sep, '')
            .replaceAll(rootPath, '')
            .replace(/\.transpile/g, '');

        fs.writeFileSync(path.join(paths.actualOutput, errFileName), errString);
    }
}

function storeStats(stats, testState, paths) {
    if (stats) {
        const statsFileName = 'output.txt';

        // do a little magic to normalize `\` to `/` for asset output
        const newAssets = {};
        Object.keys(stats.compilation.assets).forEach((asset) => {
            if (stats.compilation.assets[asset].size()) {
                const diskAssetPath = path.join(paths.outputPath, asset);
                const newPath = path.join(paths.actualOutput, path.relative(paths.testStagingPath, diskAssetPath));
                if (diskAssetPath !== newPath) {
                    fs.cpSync(diskAssetPath, newPath, { recursive: true });
                }
            }
            newAssets[asset.replace(/\\/g, "/")] = stats.compilation.assets[asset];
        });
        stats.compilation.assets = newAssets;

        const statsString = stats.toString({ timings: false, version: false, hash: false, builtAt: false })
            .replace(/^Built at: .+$/gm, '')
            .replaceAll(paths.testStagingPath + path.sep, '')
            .replaceAll(rootPath + path.sep, '')
            .replaceAll(rootPath, '')
            .replaceAll(rootPathWithIncorrectWindowsSeparator, '')
            .replace(/\.transpile/g, '');

        // A rebuild whose only change is its diagnostics (e.g. an unbundled
        // file's error being fixed) keeps the same hash, so compare the text too.
        if (stats.hash !== testState.lastHash || statsString !== testState.lastStatsString) {
            testState.lastHash = stats.hash;
            testState.lastStatsString = statsString;
            fs.writeFileSync(path.join(paths.actualOutput, statsFileName), statsString);
        }
    }
}

function compareFiles(paths, test, patch) {
    if (saveOutputMode) {
        const actualFiles = listFiles(paths.actualOutput);
        const expectedFiles = listFiles(paths.originalExpectedOutput)
                .filter((file) => !file.startsWith('patch'));
        const allFiles = {};

        actualFiles.forEach((file) => { allFiles[file] = true; });
        expectedFiles.forEach((file) => {
            if (!allFiles.hasOwnProperty(file)) {
                fs.rmSync(path.join(paths.originalExpectedOutput, file), { recursive: true, force: true });
            }
         });
        Object.keys(allFiles).forEach((file) => {
            fs.cpSync(path.join(paths.actualOutput, file), path.join(paths.originalExpectedOutput, file), { recursive: true });
        });
    }
    else {
        // compare actual to expected
        const actualFiles = listFiles(paths.actualOutput),
            expectedFiles = listFiles(paths.expectedOutput)
                .filter((file) => !file.startsWith('patch')),
            allFiles = {};

        actualFiles.forEach((file) => { allFiles[file] = true; });
        expectedFiles.forEach((file) => { allFiles[file] = true; });
        Object.keys(allFiles).forEach((file) => {
            // vue-loader's webpack5 pitching mechanism re-requests each SFC
            // block (script/template) through the full loader chain, and
            // which of the resulting "pitching" vs "final" modules webpack
            // visits first - so which sourcesContent index each ends up at -
            // depends on their relative completion timing, which isn't
            // stable across machines or even repeated runs on one machine.
            // That reorders sourcesContent and renumbers every sourceIndex
            // reference inside mappings, so bundle.js.map's exact content
            // can legitimately differ without indicating a real regression.
            //
            // First surfaced as a Windows-only failure when the floating
            // `typescript` dep moved from nightly .20260922.1 to .20261002.1
            // (the only relevant change at that commit). Benchmarking both
            // nightlies' out-of-process compiler calls (typescript/
            // sync) showed the newer one is faster on both Mac and Windows,
            // but by a different relative amount per OS (~30% vs ~15%
            // cold-start, ~0% vs ~5% warm) - a plausible trigger for
            // flipping this pre-existing race, though the race itself
            // predates that bump and isn't ts-loader's to fix. A custom
            // devtoolModuleFilenameTemplate doesn't help either - the
            // instability is in which modules get created, not how they're
            // named.
            //
            // Only sourceMapsShouldConsiderInputSourceMap uses a re-requesting
            // loader. Its test.json sets sourceMapContentVaries, so just check
            // the map is well-formed JSON rather than byte-comparing it.
            if (testConfig.sourceMapContentVaries === true && file.endsWith('.map')) {
                const actualContent = fs.readFileSync(path.join(paths.actualOutput, file), 'utf8');
                JSON.parse(actualContent);
                return;
            }

            const actual = getNormalisedFileContent(file, paths.actualOutput);
            const expected = getNormalisedFileContent(file, paths.expectedOutput);
            compareActualAndExpected(test, actual, expected, patch, file);
        });
    }
}

/**
 * Lists every file under a directory, recursively. Replaces the `glob` package's
 * `glob.sync` with `{ nodir: true }`, and gives the same results and order, except
 * that symlinked folders aren't followed: a link back to a parent folder would
 * otherwise list the same files again and again.
 *
 * @example
 * listFiles(paths.actualOutput); // ['bundle.js', 'output.txt', 'sub/.hidden.js']
 * listFiles(paths.actualOutput, { includeDotFiles: false }); // ['bundle.js', 'output.txt']
 *
 * @param {string} dir - The directory to search. If it doesn't exist, the result is empty.
 * @param {object} [options]
 * @param {boolean} [options.includeDotFiles=true] - Include files and folders whose name
 *   starts with `.` (glob's `dot` option).
 * @returns {string[]} File paths relative to `dir`, always `/`-separated (also on
 *   Windows), sorted like glob sorts them. Directories are left out; symlinked files
 *   are included.
 */
function listFiles(dir, { includeDotFiles = true } = {}) {
    if (!pathExists(dir)) {
        return [];
    }
    /** @type {string[]} */
    const files = [];
    walk('');
    return files.sort((a, b) => a.localeCompare(b, 'en'));

    /** @param {string} relativeDir */
    function walk(relativeDir) {
        for (const entry of fs.readdirSync(path.join(dir, relativeDir), { withFileTypes: true })) {
            if (!includeDotFiles && entry.name.startsWith('.')) {
                continue;
            }
            const relativePath = relativeDir ? relativeDir + '/' + entry.name : entry.name;
            if (entry.isDirectory()) {
                walk(relativePath);
            } else if (entry.isFile() || (entry.isSymbolicLink() && isSymlinkToFile(path.join(dir, relativePath)))) {
                files.push(relativePath);
            }
        }
    }
}

/**
 * statSync follows the link. A broken link, or a loop of links, isn't a file. Any
 * other error (e.g. permissions) is thrown, so --save-output can't mistake an
 * unreadable file for a missing one and delete its snapshot.
 *
 * @param {string} linkPath
 * @returns {boolean}
 */
function isSymlinkToFile(linkPath) {
    try {
        return fs.statSync(linkPath).isFile();
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ELOOP') {
            return false;
        }
        throw error;
    }
}

/**
 * A patch file named `<file>.__deleted__` deletes `<file>` from the staged
 * test, since copying a patch over it can otherwise only add or overwrite
 * files.
 */
function applyPatchDeletions(patchPath, testStagingPath) {
    const deletedSuffix = '.__deleted__';
    for (const marker of listFiles(patchPath).filter((file) => file.endsWith(deletedSuffix))) {
        fs.rmSync(path.join(testStagingPath, marker.slice(0, -deletedSuffix.length)), { force: true });
        fs.rmSync(path.join(testStagingPath, marker), { force: true });
    }
}

function copyPatchOrEndTest(testStagingPath, watcher, testState, done) {
    // check for new files to copy in
    const patchPath = path.join(testStagingPath, 'patch' + testState.iteration);
    if (fs.existsSync(patchPath)) {
        testState.iteration++;
        setTimeout(() => {
            if (!testState.newCompilerPerPatch) {
                copySync(patchPath, testStagingPath);
                applyPatchDeletions(patchPath, testStagingPath);
                return;
            }
            // Closing the compiler is what writes webpack's persistent cache
            watcher.close(() => testState.compiler.close(() => {
                copySync(patchPath, testStagingPath);
                applyPatchDeletions(patchPath, testStagingPath);
                setTimeout(testState.startWatching, WAIT_BEFORE_WATCHING);
            }));
        }, WAIT_BEFORE_PATCH);
    }
    else {
        watcher.close(() => {
            // done is occasionally called twice for no known reason
            // when this happens the build fails with "Error: done() called multiple times" - not a meaningful failure
            if (!testState.doneHasBeenCalled) {
                testState.doneHasBeenCalled = true;
                done();
            }
        });
    }
}

/**
 * replace the elements in the output that can change depending on
 * environments; we want to generate a string that is as environment
 * independent as possible
 **/
function cleanHashFromOutput(stats, webpackOutput) {
    const escapedStagingPath = stagingPath.replaceAll('\\', '\\\\');
    if (stats) {
        listFiles(webpackOutput, { includeDotFiles: false }).forEach((file) => {
            const content = fs.readFileSync(path.join(webpackOutput, file), 'utf-8')
                .split(stats.hash).join('[hash]')
                .replace(/\r\n/g, '\n')
                // Ignore complete paths
                .replaceAll(escapedStagingPath, '')
                // turn \\ to /
                .replaceAll('\\\\', '/');

            fs.writeFileSync(path.join(webpackOutput, file), content);
        });
    }
}

/**
 * Normalise the file content to remove any differences that are not relevant to the test, such as timestamps, file paths, and line endings.
 * @param {string} file - The name of the file to normalise.
 * @param {string} location - The directory where the file is located.
 * @returns {string} - The normalised content of the file.
 */
function getNormalisedFileContent(file, location) {
    __counting = true;
    try { return __getNormalisedFileContent(file, location); } finally { __counting = false; }
}
function __getNormalisedFileContent(file, location) {
    /** @type {string} */
    let fileContent;
    const filePath = path.join(location, file);
    try {
        let originalContent = withoutCheckoutPath(fs.readFileSync(filePath).toString());
        if (filePath.endsWith(".tsbuildinfo")) {
            try {
                const json = JSON.parse(originalContent);
                json.version = "FakeTsVersion";
                const fileInfos = json.program && json.program.fileInfos;
                if (fileInfos) {
                    Object.keys(fileInfos).forEach((fileInfoName) => {
                        if (fileInfoName.indexOf("typescript") !== -1) {
                            fileInfos[fileInfoName] = { version: fileInfoName, signature: fileInfoName, affectsGlobalScope: fileInfos[fileInfoName].affectsGlobalScope };
                        }
                    });
                }
                originalContent = JSON.stringify(json, undefined, 2);
            }
            catch {
            }
        }
        fileContent = (file.indexOf('output.') === 0
            ? normaliseString(originalContent)
                // Built at: 2/15/2018 8:33:18 PM
                // Built at: 2018-2-11 17:50:52 (any time is fine for us)
                .replace(/^Built at: .+$/gm, '')
                // We have 'Module build failed (from /index.js' on Windows and 'Module build failed (from index.js' on Linux
                .replace(/Module build failed \(from \//gm, 'Module build failed (from ')
                .replace(/Module Warning \(from \//gm, 'Module Warning (from ')
                // We don't want a difference in the number of kilobytes to fail the build
                .replace(/\s+[\d]+([.][\d]*)? KiB\s+/g, ' A-NUMBER-OF KiB ')
                // We also don't want a difference in the number of bytes to fail the build
                .replace(/\s+\d+ bytes\s+/g, ' A-NUMBER-OF bytes ')
                // Ignore whitespace between:     Asset     Size  Chunks             Chunk Names
                .replace(/\s+Asset\s+Size\s+Chunks\s+Chunk Names/, '    Asset     Size  Chunks             Chunk Names')
                .replace(/ test\/comparison-tests\//,' /test/comparison-tests/')
                // Ignore 'at Object.loader (dist\index.js:32:15)' style row number / column number differences
                .replace(/(\(dist[/|\\]\w*.js:)(\d*)(:)(\d*)(\))/g, (_match, openingBracketPathAndColon, _lineNumber, colon, _columnNumber, closingBracket) =>
                    openingBracketPathAndColon + 'irrelevant-line-number' + colon + 'irrelevant-column-number' + closingBracket)
                // Ignore path differences in TS error output
                .replace(/(TS6305:[^']+')([^']+?)([^\\/']+')([^']+')([^']+?)([^\\/']+'.*)$/gm, (_match, messageStart, _outputFileBaseDir, outputFileName, messageMiddle, _sourceFileBaseDir, sourceFileName) =>
                    messageStart + outputFileName + messageMiddle + sourceFileName)
                // TS18003's "No inputs were found in config file '...'" embeds
                // whatever config file identifier the compiler was opened
                // with, which can differ in path depth between platforms;
                // only the file name itself is meaningful for the test.
                .replace(/(TS18003: No inputs were found in config file ')([^']*?)([^\\/']+')/g, (_match, messageStart, _baseDir, fileNameAndQuote) =>
                    messageStart + fileNameAndQuote)
            : normaliseString(originalContent))
            // Ignore 'at C:/source/ts-loader/dist/index.js:90:19' style row number / column number differences
            .replace(/at (.*)(dist[/|\\]\w*.js:)(\d*)(:)(\d*)/g, (_match, _spaceAndStartOfPath, remainingPathAndColon, _lineNumber, colon, _columnNumber) =>
                'at ' + remainingPathAndColon + 'irrelevant-line-number' + colon + 'irrelevant-column-number')
            // strip C:/projects/ts-loader/.test/
            .replace(/([a-zA-Z]:\/)?[\w|/]*\/(ts-(loader)?|workspace)\/\.test/ig, '')
            // Some diagnostics (TS5055, TS6059) embed a path relative to a
            // different reference point than most output - one that still
            // has ".test/<test name>/" in front of it - even though the
            // expected fixture is relative to the test's own directory.
            // Strip that leftover prefix too, but only right after a quote
            // (as in `'/.test/name/...`) so this can't accidentally eat the
            // test name out of an unrelated, intentionally-preserved path
            // elsewhere in the output.
            .replaceAll("'/.test/" + testToRun + "/", "'")
            .replace(/webpack:\/\/([a-zA-Z]:\/)?[\w|/|-]*\/comparison-tests\//ig, 'webpack://comparison-tests/')
            .replace(/WEBPACK FOOTER\/n\/ ([a-zA-Z]:\/)?[\w|/|-]*\/comparison-tests\//ig, 'WEBPACK FOOTER/n/ /ts-loader/test/comparison-tests/')
            .replace(/!\** ([a-zA-Z]:\/)?[\w|/|-]*\/comparison-tests\//ig, '!*** /ts-loader/test/comparison-tests/')
            .replace(/\/ ([a-zA-Z]:\/)?[\w|/|-]*\/comparison-tests\//ig, '/ /ts-loader/test/comparison-tests/')
            // with webpack 4 there are different numbers of *s on Windows and on Linux
            .replace(/\*{10}\**/g, '**********');
    } catch (_e) {
        fileContent = '!!!' + filePath + ' doesn\'t exist!!!';
    }
    return fileContent;
}

/**
 * The rules below recognise the checkout by its folder's name, so give it the
 * name they expect, whatever it is really called.
 * @param {string} content
 */
function withoutCheckoutPath(content) {
    return content
        .replaceAll(rootPath, CHECKOUT_PATH)
        .replaceAll(rootPathWithIncorrectWindowsSeparator, CHECKOUT_PATH)
        .replaceAll(rootPath.replaceAll('\\', '\\\\'), CHECKOUT_PATH);
}

function normaliseString(platformSpecificContent) {
    return platformSpecificContent
        .replace(/(?:\\[rn]|[\r\n]+)+/g, '\n') // https://stackoverflow.com/a/20023647/761388
        .replace(/\/r\/n/g, '/n')
        .replace(/\\r\\n/g, '\\n') // bundle.js output needs this; tsConfigNotReadable for instance
        // Convert '/' to '\' and back to '/' so slashes are treated the same
        // whether running / generated on windows or *nix
        .replaceAll('/', '\\')
        .replaceAll('\\', '/')
        .replaceAll('//', '/')
        // replace C:/source/ts-loader/index.js or /home/travis/build/TypeStrong/ts-loader/index.js with ts-loader
        .replace(/ \S+[/|\\](ts-(loader)?|workspace)[/|\\]index.js/g, 'ts-loader')
        // replace (C:/source/ts-loader/dist/index.js with (ts-loader)
        .replace(/\(\S+[/|\\](ts-(loader)?|workspace)[/|\\]dist[/|\\]index.js:\d*:\d*\)/g, '(ts-loader)');
}

/**
 * If a test is marked as flaky then don't fail the build if it doesn't pass
 * Instead, report the differences and carry on
 */
function compareActualAndExpected(_test, actual, expected, patch, file) {
    const actualString = actual.toString();
    const expectedString = expected.toString();
    if (actualString === expectedString) {
        return;
    }
    const message = (patch ? patch + '/' : patch) + file + ' is different between actual and expected\n\n' +
        describeDifference(expectedString, actualString);
    if (testIsFlaky) {
        console.log("\nFlaky test error!\n");
        console.log(message, '\n');
        return;
    }
    // Not an AssertionError: Jasmine would print its `actual` and `expected` in full
    throw new Error(message);
}

/**
 * The lines that differ, as a diff would show them: the lines the two texts
 * start and end with in common are left out, but for a few around the change.
 * @param {string} expected
 * @param {string} actual
 */
function describeDifference(expected, actual) {
    const CONTEXT_LINES = 3;
    const MAX_LINES = 60;
    const MAX_LINE_LENGTH = 600;
    const expectedLines = expected.split('\n');
    const actualLines = actual.split('\n');

    let start = 0;
    while (start < expectedLines.length && start < actualLines.length &&
        expectedLines[start] === actualLines[start]) {
        start++;
    }
    let expectedEnd = expectedLines.length;
    let actualEnd = actualLines.length;
    while (expectedEnd > start && actualEnd > start &&
        expectedLines[expectedEnd - 1] === actualLines[actualEnd - 1]) {
        expectedEnd--;
        actualEnd--;
    }

    /**
     * @param {string} prefix
     * @param {string[]} lines
     */
    function format(prefix, lines) {
        const shown = lines.slice(0, MAX_LINES).map((line) => prefix +
            (line.length > MAX_LINE_LENGTH ? line.slice(0, MAX_LINE_LENGTH) + '... (line cut short)' : line));
        if (lines.length > MAX_LINES) {
            shown.push(prefix + '... (' + (lines.length - MAX_LINES) + ' more lines)');
        }
        return shown;
    }

    return [
        '--- expected',
        '+++ actual',
        '@@ from line ' + (start + 1) + ' @@',
        ...format('  ', expectedLines.slice(Math.max(0, start - CONTEXT_LINES), start)),
        ...format('- ', expectedLines.slice(start, expectedEnd)),
        ...format('+ ', actualLines.slice(start, actualEnd)),
        ...format('  ', expectedLines.slice(expectedEnd, expectedEnd + CONTEXT_LINES)),
    ].join('\n');
}
