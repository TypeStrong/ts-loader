var path = require('path');

// The files that app.ts imports are in a folder with `#` in its name. webpack
// writes that `#` as `\0#` in a module's `resource`, which is therefore not
// the path of its file. top.ts imports mid.ts, which imports dep.ts, and
// gives `top` the type of what dep.ts exports.
// - patch0: dep.ts changes that type, and a new compiler builds dep.ts and
//   mid.ts and takes the module of top.ts from webpack's persistent cache.
//   The new error of top.ts is found by the check at the end of the build,
//   which has the path of the file and no resource: the error is still put
//   on the module of top.ts.
// - patch1: app.ts changes, and another new compiler takes every other module
//   from the cache. The error of top.ts is reported again, once, on the same
//   module.
// - patch2: top.ts changes and is compiled, with another error. That one is
//   found for the module's resource, and takes the place of the first.
// - patch3: dep.ts changes its type to the one top.ts now wants, and top.ts
//   comes from the cache again, with its error. The check finds none, and the
//   error is taken off the module.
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
