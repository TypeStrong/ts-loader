'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const webpack = require('webpack');
const { findSpecFiles } = require('./findSpecFiles');
const { expectedErrorsFileName, hasExpectedErrors } = require('./expectedErrors');
const { getSkipReason, NO_TEST_MATCHED_EXIT_CODE } = require('../testConfig');

process.env.NODE_ENV = 'test';

const indexOfSingleTest = process.argv.indexOf('--single-test');
const singleTestToRun = indexOfSingleTest !== -1 && process.argv[indexOfSingleTest + 1];
const watch = process.argv.indexOf('--watch') !== -1 && !!singleTestToRun;
const debug = process.argv.indexOf('--debug') !== -1;
const transpileOnlyOnly = process.argv.indexOf('--transpile-only') !== -1;
const indexOfTestCriteria = process.argv.indexOf('--match-test');
const testCriteria =
  indexOfTestCriteria !== -1 && new RegExp(process.argv[indexOfTestCriteria + 1]);

// A watched or debugged suite owns the terminal, so it runs alone and in one mode
const interactive = watch || debug;

// How many suites run at once. Each is its own process, which builds and then runs its specs.
const indexOfConcurrency = process.argv.indexOf('--concurrency');
const concurrency = interactive
    ? 1
    : indexOfConcurrency !== -1
        ? parseConcurrency(process.argv[indexOfConcurrency + 1])
        : os.availableParallelism();

// A suite takes about a second; one still running after this long has hung
const SUITE_TIMEOUT_MS = 5 * 60 * 1000;
// How long a process that was asked to stop has to do so, before it is killed
const KILL_AFTER_MS = 5 * 1000;
// `pnpm install` takes a few seconds. It fetches from the registry, and has been
// seen to stall there on a CI runner, so it is stopped early and tried again.
const INSTALL_TIMEOUT_MS = 60 * 1000;
const INSTALL_ATTEMPTS = 3;

const testDir = __dirname;
const pnpmPath = path.resolve(__dirname, '../../node_modules/pnpm/bin/pnpm.mjs');

/**
 * One run of a test: a test with specs or expected errors runs twice, with and without transpileOnly.
 * @typedef {object} Suite
 * @property {string} name what the run is called in the output
 * @property {string} testName the test's folder name
 * @property {string} script the script that runs it, from this folder
 * @property {string[]} args
 */

/** @type {string[]} */
const passingSuites = [];
/** @type {string[]} */
const failingSuites = [];

runTests().catch((err) => {
    console.error(err);
    process.exit(1);
});

async function runTests() {
    const start = Date.now();

    // The same skips for a single test as for a full run, so --watch, --debug and
    // the VS Code launch config respect them too
    const matchingTestNames = singleTestToRun
        ? [getTestNameFromPath(singleTestToRun)]
        : fs.readdirSync(testDir)
            .filter(isTestDirectory)
            .filter((testName) => (testCriteria ? !!testName.match(testCriteria) : true));
    if (testCriteria && !singleTestToRun && matchingTestNames.length === 0) {
        console.log('No test matches --match-test ' + testCriteria);
        process.exit(NO_TEST_MATCHED_EXIT_CODE);
    }
    // After --match-test, so only the selected tests' test.json can skip or fail them
    const testNames = matchingTestNames.filter(isRunnableTest);

    /** @type {Suite[]} */
    const suites = [];
    for (const testName of testNames) {
        const testPath = path.join(testDir, testName);
        if (!fs.existsSync(testPath)) {
            console.log('TEST DOES NOT EXIST AT THIS LOCATION: ' + testPath);
            failingSuites.push(testName);
        } else if (!(await installDependencies(testName))) {
            failingSuites.push(testName);
        } else {
            suites.push(...getSuites(testName));
        }
    }

    console.log(`\nStarting to run ${suites.length} test suites, ${Math.min(concurrency, suites.length)} at a time...\n`);

    const results = await runSuitesInPool(suites, concurrency);
    suites.forEach((suite, index) => {
        (results[index] ? passingSuites : failingSuites).push(suite.name);
    });

    console.log('\n-------------------------------------------------------------------------\n');
    console.log((passingSuites.length + failingSuites.length) + ' test suites took ' + ((Date.now() - start) / 1000) + ' seconds to run.\n');
    if (passingSuites.length > 0) {
        console.log(passingSuites.length + ' test suite(s) passed.\n\n - ' + passingSuites.join('\n - ') + '\n');
    }

    if (failingSuites.length > 0) {
        console.log(failingSuites.length + ' test suite(s) failed.\n\n - ' + failingSuites.join('\n - ') + '\n');
        process.exit(1);
    }
    else {
        console.log('No tests failed; congratulations!');
    }
}

/** @param {string | undefined} value */
function parseConcurrency(value) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error('--concurrency must be a whole number of 1 or more');
    }
    return parsed;
}

/** @param {string} testName */
function isTestDirectory (testName) {
    const testPath = path.join(testDir, testName);
    return fs.statSync(testPath).isDirectory();
}

/**
 * Applies the rules in a test's `test.json` (see test/testConfig.js). An invalid
 * test.json fails that test rather than stopping the whole run.
 * @param {string} testName
 */
function isRunnableTest (testName) {
    let skipReason;
    try {
        skipReason = getSkipReason(path.join(testDir, testName), webpack.version);
    } catch (err) {
        console.log('Failing test ' + testName + ' as its test.json is invalid: ' + (err instanceof Error ? err.message : err));
        failingSuites.push(testName);
        return false;
    }
    if (skipReason) {
        console.log('Skipping test ' + testName + ': ' + skipReason);
        return false;
    }
    return true;
}

/** @param {string} testNameOrPath */
function getTestNameFromPath (testNameOrPath) {
    const tsLoaderPath = path.resolve(__dirname, '../..');
    const tsLoaderBasename = path.basename(tsLoaderPath);
    const executionTestsRelativeRoot = path.relative(tsLoaderPath, __dirname);
    const executionTestsAbsoluteRoot = path.join(tsLoaderPath, executionTestsRelativeRoot);
    // It wasn’t a path in execution-tests; assume it was a test name
    if (testNameOrPath.indexOf(path.join(tsLoaderBasename, executionTestsRelativeRoot)) === -1) {
        return testNameOrPath;
    }
    // E.g. projectReferences/lib/index.ts
    const testPathRelativeToExecutionTests = path.relative(executionTestsAbsoluteRoot, testNameOrPath);
    return testPathRelativeToExecutionTests.split(path.sep)[0];
}

/**
 * The pnpm test is the one test that installs anything: its point is the node_modules
 * layout that pnpm makes. pnpm is a devDependency of ts-loader, at the version in
 * the lockfile, so nothing is installed globally.
 * @param {string} testName
 * @returns {Promise<boolean>} whether the test is ready to run
 */
async function installDependencies(testName) {
    const testPath = path.join(testDir, testName);
    if (!fs.existsSync(path.join(testPath, 'pnpm-lock.yaml'))) {
        return true;
    }
    for (let attempt = 1; attempt <= INSTALL_ATTEMPTS; attempt++) {
        const { passed, output } = await runProcess([pnpmPath, 'install', '--frozen-lockfile'], testPath, false, INSTALL_TIMEOUT_MS);
        if (passed) {
            return true;
        }
        console.log(`pnpm install failed in ${testPath} (attempt ${attempt} of ${INSTALL_ATTEMPTS})\n\n${output}\n`);
    }
    return false;
}

/**
 * @param {string} testName
 * @returns {Suite[]}
 */
function getSuites(testName) {
    const testPath = path.join(testDir, testName);
    const hasSpecs = findSpecFiles(testPath).length > 0;
    /** @type {string} */
    let script;
    if (hasExpectedErrors(testPath)) {
        if (hasSpecs) {
            // Its specs would never run, as the build is expected to fail
            console.log(`Failing test ${testName} as it has both spec files and ${expectedErrorsFileName}`);
            failingSuites.push(testName);
            return [];
        }
        // Built with its own webpack.config.js, to compare the build's errors
        script = 'run-expected-errors.js';
    } else if (hasSpecs) {
        script = 'run-specs.js';
    } else {
        // Only built, with its own webpack.config.js
        return [{ name: testName, testName, script: 'run-webpack.js', args: [] }];
    }
    const watchArgs = watch && script === 'run-specs.js' ? ['--watch'] : [];
    /** @type {Suite[]} */
    const suites = [
        { name: testName, testName, script, args: watchArgs },
        { name: testName + ' (transpileOnly)', testName, script, args: ['--transpile-only'].concat(watchArgs) },
    ];
    if (transpileOnlyOnly) {
        return [suites[1]];
    }
    return interactive ? [suites[0]] : suites;
}

/**
 * Runs suites, each in its own process, several at a time.
 * @param {Suite[]} suites
 * @param {number} limit how many run at once
 * @returns {Promise<boolean[]>} whether each suite passed, in the order given
 */
async function runSuitesInPool(suites, limit) {
    /** @type {boolean[]} */
    const results = [];
    let next = 0;
    async function worker() {
        while (next < suites.length) {
            const index = next++;
            results[index] = await runSuite(suites[index]);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, suites.length) }, worker));
    return results;
}

/**
 * Runs a suite. Its output is held back until it ends, so suites running together
 * don't interleave, and is only shown if it failed.
 * @param {Suite} suite
 * @returns {Promise<boolean>} whether it passed
 */
async function runSuite(suite) {
    const start = Date.now();
    const nodeArgs = debug ? ['--inspect-brk=5858'] : [];
    const { passed, output } = await runProcess(
        nodeArgs.concat(path.join(__dirname, suite.script), suite.args),
        path.join(testDir, suite.testName),
        interactive
    );
    const seconds = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`${passed ? 'passed' : 'FAILED'}  ${suite.name} (${seconds}s)`);
    if (!passed && output) {
        console.log(`\n${output}\n`);
    }
    return passed;
}

/**
 * Runs Node with the given arguments.
 * @param {string[]} args
 * @param {string} cwd
 * @param {boolean} inheritStdio write straight to the terminal, with no timeout: for a watched or debugged suite
 * @param {number} [timeoutMs] how long it may run before it is stopped
 * @returns {Promise<{ passed: boolean, output: string }>}
 */
function runProcess(args, cwd, inheritStdio, timeoutMs = SUITE_TIMEOUT_MS) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, args, {
            cwd,
            stdio: inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        if (child.stdout && child.stderr) {
            child.stdout.on('data', (data) => (output += data));
            child.stderr.on('data', (data) => (output += data));
        }
        let timedOut = false;
        /** @type {NodeJS.Timeout | undefined} */
        let killTimeout;
        const timeout = inheritStdio
            ? undefined
            : setTimeout(() => {
                timedOut = true;
                child.kill();
                // run-specs.js handles SIGTERM in JavaScript, to tidy up, which a
                // spec stuck in synchronous code never gets to run
                killTimeout = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS);
            }, timeoutMs);
        let finished = false;
        /** @param {boolean} passed */
        function finish(passed) {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(timeout);
            clearTimeout(killTimeout);
            if (timedOut) {
                output += `\nStopped, as it was still running after ${timeoutMs / 1000} seconds`;
            }
            resolve({ passed: passed && !timedOut, output });
        }
        child.on('error', (err) => {
            output += String(err);
            finish(false);
        });
        child.on('close', (code) => finish(code === 0));
    });
}
