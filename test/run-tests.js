'use strict';

// Runs both test packs, passing each the arguments given. The second runs even
// if the first fails, so one run reports every failure.
var path = require('path');
var webpackVersion = require('webpack/package.json').version;
var typescript = require('typescript');
var spawnSync = require('child_process').spawnSync;

console.log('Using webpack version --' + webpackVersion);
console.log('Using typescript version ' + typescript.version);

var testArgs = process.argv.slice(2);

var passed = [
    // link-test-lib.js sets up the comparison tests' npmLink test
    run('comparison-tests/link-test-lib.js', []) && run('comparison-tests/run-tests.js', testArgs),
    run('execution-tests/run-tests.js', testArgs),
];

if (passed.includes(false)) {
    process.exit(1);
}

/**
 * Runs a script in its own process. The arguments are passed as they are, not
 * through a shell, so a --match-test regex needs no extra quoting.
 * @param {string} script path from this folder
 * @param {string[]} args
 * @returns {boolean} whether it succeeded
 */
function run(script, args) {
    var result = spawnSync(process.execPath, [path.join(__dirname, script)].concat(args), { stdio: 'inherit' });
    return result.status === 0;
}
