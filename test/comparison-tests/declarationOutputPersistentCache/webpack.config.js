var path = require('path');

// Each patch is built by a new compiler. unbundled.ts is a project file that
// no module is of.
// - patch0: nothing ts-loader compiles changes, so every module comes from
//   webpack's persistent cache and ts-loader doesn't run. The .d.ts files of
//   a.ts and b.ts come from the cache with their modules; unbundled.d.ts,
//   which no module holds, is not emitted.
// - patch1: b.ts changes and is built. a.ts is cached and keeps its a.d.ts,
//   and ts-loader emits unbundled.d.ts.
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
