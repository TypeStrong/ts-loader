const path = require('path');

// webpack 4 takes this `cache` too, as its in-memory store: it has no
// persistent cache. other.ts, which nothing imports, has the error.
// Read-only, so that webpack 5 never has a cache to build from.
module.exports = {
    mode: 'development',
    entry: './app.ts',
    cache: { type: 'filesystem', readonly: true },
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
