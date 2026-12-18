var path = require('path');

// The project has allowJs and checkJs, and the rule for ts-loader is for .ts
// files only: webpack bundles util.js without ts-loader, and its type error is
// reported on its module, which webpack keeps in its persistent cache.
// Each patch is built by a new compiler with that cache.
// - patch0: app.ts changes and still imports util.js. This build has webpack
//   store app.ts apart from util.js.
// - patch1: app.ts no longer imports util.js, so it is no longer a file of
//   the project, and tsc finds nothing wrong. webpack takes util.js's module
//   from the cache, for legacy.js, with the error on it. It is not reported
//   any more.
// - patch2: legacy.js changes, which ts-loader has nothing to do with, so it
//   doesn't run at all. The error does not come back with util.js's module:
//   ts-loader had webpack store that module again when it took the error off.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './legacy.js'],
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
