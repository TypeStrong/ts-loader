var path = require('path');

// With `declaration`, the .d.ts files are assets of every build, also of one
// that compiles nothing. unbundled.ts is a project file that no module is of.
// - patch0: nothing ts-loader compiles changes, so a new compiler takes every
//   module from webpack's persistent cache and ts-loader doesn't run. The
//   .d.ts files come from the cache with the modules.
// - patch1: dep.ts changes, and with it the declarations of app.ts, whose
//   module is taken from the cache with the app.d.ts of before.
// - patch2: nothing changes again, and the app.d.ts of patch1 is restored.
module.exports = {
    mode: 'development',
    entry: './app.ts',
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
