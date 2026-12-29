var path = require('path');

// Each patch is built by a new compiler. unbundled.ts is in the project but
// nothing imports it, so it has no webpack module.
// - patch0: no source file changes. Every module comes from webpack's
//   persistent cache and ts-loader doesn't run. a.d.ts and b.d.ts are emitted
//   from the cache; unbundled.d.ts is not emitted.
// - patch1: b.ts changes and is built. a.ts stays cached and a.d.ts is still
//   emitted. ts-loader runs, so unbundled.d.ts is emitted too.
module.exports = {
    mode: 'development',
    entry: ['./a.ts', './b.ts'],
    output: {
        filename: 'bundle.js'
    },
    cache: {
        type: 'filesystem',
        cacheDirectory: path.join(__dirname, '.cache')
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader' }
        ]
    }
}
