'use strict';

const fs = require('fs');
const path = require('path');

const specFilePattern = /\.tests\.(js|tsx?)$/;

/**
 * A test's spec files: every `*.tests.ts`, `*.tests.tsx` and `*.tests.js` in its
 * folder, wherever it is (other than in node_modules).
 * @param {string} testPath the test's folder
 * @returns {string[]} absolute paths, sorted
 */
function findSpecFiles(testPath) {
    /** @type {string[]} */
    const specFiles = [];
    /** @param {string} directory */
    function search(directory) {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const entryPath = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (entry.name !== 'node_modules') {
                    search(entryPath);
                }
            } else if (specFilePattern.test(entry.name)) {
                specFiles.push(entryPath);
            }
        }
    }
    search(testPath);
    return specFiles.sort();
}

module.exports = { findSpecFiles };
