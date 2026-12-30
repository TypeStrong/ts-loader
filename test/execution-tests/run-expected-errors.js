'use strict';

// Run from a test's directory. Builds the test's webpack.config.js once, into a
// temporary folder, and compares the errors and warnings of the build with the
// test's expectedErrors.json (see expectedErrors.js). Exits with 1 if they differ.
//
//   node run-expected-errors.js                    build as the config says
//   node run-expected-errors.js --transpile-only   build with ts-loader's transpileOnly option on
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseArgs } = require('util');
const webpack = require('webpack');
const { readExpectation, describeDiagnostic, compareDiagnostics } = require('./expectedErrors');
const { setTranspileOnly } = require('./setTranspileOnly');

const { values } = parseArgs({ options: { 'transpile-only': { type: 'boolean' } } });
const transpileOnly = !!values['transpile-only'];
const testPath = process.cwd();

const outputPath = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-loader-execution-test-'));
process.on('exit', () => {
    try {
        fs.rmSync(outputPath, { recursive: true, force: true });
    } catch {
        // best effort: it is in the temporary folder
    }
});

/** @type {import('./expectedErrors').Expectation} */
let expectation;
try {
    expectation = readExpectation(testPath, transpileOnly);
} catch (err) {
    console.error('expectedErrors.json is invalid: ' + (err instanceof Error ? err.message : err));
    process.exit(1);
}

/** @type {import('webpack').Configuration} */
const config = require(path.resolve('webpack.config.js'));
if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error('The webpack.config.js of a test with an expectedErrors.json must export one config object');
}
if (transpileOnly) {
    setTranspileOnly(config);
}
config.output = Object.assign({}, config.output, { path: outputPath });

webpack(config, (err, stats) => {
    if (!err && !stats) {
        console.error(new Error('webpack returned no stats'));
        process.exitCode = 1;
        return;
    }
    // An error that fails the build is its one error.
    const errorsMatch = report('errors', expectation.errors, stats && !err ? stats.compilation.errors : [err]);
    const warningsMatch = err || !stats || expectation.warnings === undefined
        || report('warnings', expectation.warnings, stats.compilation.warnings);
    if (!errorsMatch || !warningsMatch) {
        process.exitCode = 1;
    }
});

/**
 * Compares what the build reported with what was expected, and prints how they differ.
 * @param {'errors' | 'warnings'} kind
 * @param {import('./expectedErrors').Diagnostic[]} expected
 * @param {unknown[]} reported the compilation's errors or warnings
 * @returns {boolean} whether they match
 */
function report(kind, expected, reported) {
    const actual = reported.map((error) => describeDiagnostic(error, testPath)).sort(compareByPosition);
    const { notReported, notExpected } = compareDiagnostics(expected, actual);
    if (notReported.length === 0 && notExpected.length === 0) {
        return true;
    }
    const where = transpileOnly ? `"transpileOnly"."${kind}", or "${kind}" if it has none,` : `"${kind}"`;
    console.log(`The build's ${kind} are not those that ${where} in expectedErrors.json lists.\n`);
    if (notReported.length > 0) {
        console.log(`Listed, but not reported:\n${notReported.map((d) => '  ' + JSON.stringify(d)).join('\n')}\n`);
    }
    if (notExpected.length > 0) {
        console.log(`Reported, but not listed:\n${notExpected.map((d) => '  ' + JSON.stringify(forListing(d))).join('\n')}\n`);
    }
    console.log(`All the ${kind} of the build, as expectedErrors.json would list them:\n`);
    console.log(actual.length === 0 ? '[]\n' : `[\n${actual.map((d) => '  ' + JSON.stringify(forListing(d))).join(',\n')}\n]\n`);
    return false;
}

/**
 * How an entry in expectedErrors.json would describe it: by its code if it has
 * one, and otherwise by the line of its message that says what went wrong.
 * @param {import('./expectedErrors').Diagnostic} diagnostic
 * @returns {import('./expectedErrors').Diagnostic}
 */
function forListing(diagnostic) {
    const { message, ...rest } = diagnostic;
    if (rest.code !== undefined) {
        return rest;
    }
    const lines = (message ?? '').split('\n');
    // webpack's "Module build failed (from <loader>):" is followed by the loader's own error
    const line = lines[0].startsWith('Module build failed') && lines.length > 1
        ? lines[1].replace(/^Error: /, '')
        : lines[0];
    return { ...rest, message: line };
}

/**
 * @param {import('./expectedErrors').Diagnostic} a
 * @param {import('./expectedErrors').Diagnostic} b
 */
function compareByPosition(a, b) {
    return (a.file ?? '').localeCompare(b.file ?? '')
        || (a.line ?? 0) - (b.line ?? 0)
        || (a.column ?? 0) - (b.column ?? 0)
        || (a.code ?? '').localeCompare(b.code ?? '');
}
