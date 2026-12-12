'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Why a test shouldn't run, read from the optional `test.json` in its folder,
 * or undefined if it should run:
 * - `"skip": "<reason>"`: always skipped, with that reason
 * - `"minWebpack": 5`: skipped on older webpack
 * Throws if test.json is invalid.
 * @param {string} testPath the test's folder
 * @param {string} webpackVersion the installed webpack's version
 * @returns {string | undefined}
 */
function getSkipReason(testPath, webpackVersion) {
    const testConfigPath = path.join(testPath, 'test.json');
    if (!fs.existsSync(testConfigPath)) {
        return undefined;
    }
    const { minWebpack, skip } = JSON.parse(fs.readFileSync(testConfigPath, 'utf8'));
    if (minWebpack !== undefined && !(Number.isInteger(minWebpack) && minWebpack > 0)) {
        throw new Error('"minWebpack" must be a webpack major version number, e.g. 5');
    }
    if (skip !== undefined && !(typeof skip === 'string' && skip !== '')) {
        throw new Error('"skip" must be the reason the test is skipped');
    }
    if (skip !== undefined) {
        return skip;
    }
    if (minWebpack !== undefined && Number(webpackVersion.split('.')[0]) < minWebpack) {
        return 'it needs webpack ' + minWebpack + ' or later; the installed version is ' + webpackVersion;
    }
    return undefined;
}

/**
 * A test pack's exit code when --match-test matches none of its tests. Not 0, as
 * a mistyped expression would then look like tests that passed. Not 1 either:
 * `npm test` gives both packs the same expression, and the tests it names may
 * only be in one of them (see test/run-tests.js).
 */
const NO_TEST_MATCHED_EXIT_CODE = 2;

module.exports = { getSkipReason, NO_TEST_MATCHED_EXIT_CODE };
