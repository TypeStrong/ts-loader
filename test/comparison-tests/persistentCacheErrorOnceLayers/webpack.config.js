var path = require('path');

// app.ts is in two layers, so two modules compile it, both through ts-loader.
// Its type error is reported once, however the modules reach the build.
// - patch0: a file ts-loader doesn't compile changes, and a new compiler
//   restores every other module from webpack's persistent cache. ts-loader
//   isn't called at all, and webpack reports the errors each restored module
//   holds, so only one of the two can hold the error.
// - patch1: other.ts changes, so ts-loader runs, with both modules of app.ts
//   restored from the cache. (other.js changes again too: see
//   vueBlocksPersistentCache.)
module.exports = {
    mode: 'development',
    // One module at a time, so that the errors come in the same order each run.
    parallelism: 1,
    entry: {
        first: { import: './app.ts', layer: 'first' },
        second: { import: './app.ts', layer: 'second' },
        other: ['./other.ts', './other.js']
    },
    output: {
        filename: '[name].js'
    },
    experiments: {
        layers: true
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
