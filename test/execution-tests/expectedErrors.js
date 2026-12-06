'use strict';

// What a test's expectedErrors.json says the build reports, and how the errors and
// warnings of a build are compared with it. They are compared by their TypeScript
// error code and where they are, not by webpack's printed output: that differs
// between webpack versions, and the wording of a message between TypeScript versions.
const fs = require('fs');
const path = require('path');

const expectedErrorsFileName = 'expectedErrors.json';

/**
 * An error or warning, as expectedErrors.json describes it and as a build's are
 * described to compare with it. In expectedErrors.json every property is optional,
 * but one of `code` and `message` is needed.
 * @typedef {object} Diagnostic
 * @property {string} [code] the TypeScript error code, e.g. "TS2322"
 * @property {string} [file] relative to the test's folder, with forward slashes
 * @property {number} [line] as tsc prints it: the first line is 1
 * @property {number} [column] as tsc prints it: the first column is 1
 * @property {string} [message] expected: text the message contains; actual: the whole message
 */

/**
 * @typedef {object} Expectation
 * @property {Diagnostic[]} errors
 * @property {Diagnostic[] | undefined} warnings undefined: the warnings aren't checked
 */

/** @param {string} testPath the test's folder */
function hasExpectedErrors(testPath) {
    return fs.existsSync(path.join(testPath, expectedErrorsFileName));
}

/**
 * Reads a test's expectedErrors.json. Throws if it is invalid.
 * @param {string} testPath the test's folder
 * @param {boolean} transpileOnly whether the build has transpileOnly on
 * @returns {Expectation}
 */
function readExpectation(testPath, transpileOnly) {
    const content = JSON.parse(fs.readFileSync(path.join(testPath, expectedErrorsFileName), 'utf8'));
    checkKeys(content, ['errors', 'warnings', 'transpileOnly'], 'expectedErrors.json');
    if (content.errors === undefined) {
        throw new Error('expectedErrors.json needs "errors": the errors the build reports');
    }
    const expectation = {
        errors: readDiagnostics(content.errors, '"errors"'),
        warnings: content.warnings === undefined ? undefined : readDiagnostics(content.warnings, '"warnings"'),
    };
    if (!transpileOnly || content.transpileOnly === undefined) {
        // Without "transpileOnly", a transpileOnly build reports the same as any other
        return expectation;
    }
    if (typeof content.transpileOnly !== 'object' || content.transpileOnly === null || Array.isArray(content.transpileOnly)) {
        throw new Error('"transpileOnly" must be an object with "errors" and, optionally, "warnings"');
    }
    checkKeys(content.transpileOnly, ['errors', 'warnings'], '"transpileOnly"');
    if (content.transpileOnly.errors === undefined) {
        throw new Error('"transpileOnly" needs "errors": the errors the build reports with transpileOnly on');
    }
    return {
        errors: readDiagnostics(content.transpileOnly.errors, '"transpileOnly"."errors"'),
        warnings: content.transpileOnly.warnings === undefined
            ? expectation.warnings
            : readDiagnostics(content.transpileOnly.warnings, '"transpileOnly"."warnings"'),
    };
}

/**
 * @param {object} value
 * @param {string[]} allowed
 * @param {string} where
 */
function checkKeys(value, allowed, where) {
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) {
            throw new Error(`${where} has an unknown property "${key}"; it can have ${allowed.map((k) => `"${k}"`).join(', ')}`);
        }
    }
}

/**
 * @param {unknown} value
 * @param {string} where
 * @returns {Diagnostic[]}
 */
function readDiagnostics(value, where) {
    if (!Array.isArray(value)) {
        throw new Error(`${where} must be a list`);
    }
    return value.map((entry, index) => {
        const entryName = `${where}[${index}]`;
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
            throw new Error(`${entryName} must be an object`);
        }
        checkKeys(entry, ['code', 'file', 'line', 'column', 'message'], entryName);
        const { code, file, line, column, message } = entry;
        if (code === undefined && message === undefined) {
            throw new Error(`${entryName} needs a "code" or a "message"`);
        }
        if (code !== undefined && !(typeof code === 'string' && /^TS\d+$/.test(code))) {
            throw new Error(`${entryName}: "code" must be a TypeScript error code, e.g. "TS2322"`);
        }
        if (file !== undefined && !(typeof file === 'string' && file !== '' && !file.includes('\\'))) {
            throw new Error(`${entryName}: "file" must be a path from the test's folder, with forward slashes`);
        }
        for (const [name, position] of [['line', line], ['column', column]]) {
            if (position !== undefined && !(Number.isInteger(position) && position > 0)) {
                throw new Error(`${entryName}: "${name}" must be a whole number of 1 or more`);
            }
        }
        if (column !== undefined && line === undefined) {
            throw new Error(`${entryName}: a "column" needs a "line"`);
        }
        if (message !== undefined && !(typeof message === 'string' && message !== '')) {
            throw new Error(`${entryName}: "message" must be text that the message contains`);
        }
        return entry;
    });
}

/**
 * Describes an error or warning of a build. ts-loader's own carry the file and
 * position they are about; for webpack's, such as "Module not found", the file is
 * the module's, and there is no position, as it would be one in the compiled code.
 * @param {any} error an entry of `compilation.errors` or `compilation.warnings`
 * @param {string} testPath the test's folder
 * @returns {Diagnostic}
 */
function describeDiagnostic(error, testPath) {
    // eslint-disable-next-line no-control-regex
    const message = String(error.message).replace(/\u001B\[[0-9;]*m/g, '');
    const code = /\bTS\d+\b/.exec(message)?.[0];
    /** @type {string | undefined} */
    const absoluteFile = typeof error.file === 'string'
        ? error.file
        : typeof error.module?.resource === 'string'
            ? error.module.resource.split('?')[0]
            : undefined;
    const file = absoluteFile === undefined
        ? undefined
        : path.relative(testPath, absoluteFile).replace(/\\/g, '/');
    const start = typeof error.file === 'string' ? error.loc?.start : undefined;
    return {
        ...(code === undefined ? {} : { code }),
        ...(file === undefined ? {} : { file }),
        ...(typeof start?.line === 'number' ? { line: start.line } : {}),
        // webpack's columns start at 0
        ...(typeof start?.line === 'number' && typeof start.column === 'number' ? { column: start.column + 1 } : {}),
        message,
    };
}

/**
 * @param {Diagnostic} expected
 * @param {Diagnostic} actual
 */
function matches(expected, actual) {
    return (expected.code === undefined || expected.code === actual.code)
        && (expected.file === undefined || expected.file === actual.file)
        && (expected.line === undefined || expected.line === actual.line)
        && (expected.column === undefined || expected.column === actual.column)
        && (expected.message === undefined || (actual.message ?? '').includes(expected.message));
}

/**
 * Pairs each expected diagnostic with a different actual one that it matches,
 * for as many as possible. An expected one may match several (it need not give
 * a position), so this is a maximum matching, not first come, first served.
 * @param {Diagnostic[]} expected
 * @param {Diagnostic[]} actual
 * @returns {{ notReported: Diagnostic[], notExpected: Diagnostic[] }}
 */
function compareDiagnostics(expected, actual) {
    /** For each actual diagnostic, the index of the expected one paired with it. @type {(number | undefined)[]} */
    const pairedWith = actual.map(() => undefined);

    /**
     * @param {number} expectedIndex
     * @param {Set<number>} tried the actual diagnostics already considered in this attempt
     * @returns {boolean} whether it was paired, moving other pairs if need be
     */
    function pair(expectedIndex, tried) {
        for (let actualIndex = 0; actualIndex < actual.length; actualIndex++) {
            if (tried.has(actualIndex) || !matches(expected[expectedIndex], actual[actualIndex])) {
                continue;
            }
            tried.add(actualIndex);
            const current = pairedWith[actualIndex];
            if (current === undefined || pair(current, tried)) {
                pairedWith[actualIndex] = expectedIndex;
                return true;
            }
        }
        return false;
    }

    const notReported = expected.filter((_, expectedIndex) => !pair(expectedIndex, new Set()));
    const notExpected = actual.filter((_, actualIndex) => pairedWith[actualIndex] === undefined);
    return { notReported, notExpected };
}

module.exports = {
    expectedErrorsFileName,
    hasExpectedErrors,
    readExpectation,
    describeDiagnostic,
    compareDiagnostics,
};
