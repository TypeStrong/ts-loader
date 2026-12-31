const fs = require('fs');
const os = require('os');
const path = require('path');

// webpack 4 takes this `cache` too, as its in-memory store: it has no
// persistent cache. other.ts, which nothing imports, has the error.
// A new folder each time, so that webpack 5 never builds from the cache.
const cacheDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-loader-execution-test-cache-'));
process.on('exit', () => fs.rmSync(cacheDirectory, { recursive: true, force: true }));

module.exports = {
    mode: 'development',
    entry: './app.ts',
    cache: { type: 'filesystem', cacheDirectory },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader' }
        ]
    }
}

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': path.join(__dirname, "../../../index.js") } }
