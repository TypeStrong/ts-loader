var path = require('path');

// app.ts has a type error that comes from types.ts, which it imports through
// util.ts. webpack doesn't build app.ts again when types.ts changes: ts-loader
// checks it again at the end of the build, and changes the errors on a module
// that webpack took from its persistent cache. webpack has to be given that
// module to store again, or the next build that takes it from the cache
// reports what the cache had. Each patch is built by a new compiler.
// - patch0: types.ts changes and the error is another. This build has webpack
//   store app.ts apart from the modules it builds from now on.
// - patch1: types.ts is fixed, and the error goes.
// - patch2: other.js changes, which ts-loader has nothing to do with, so it
//   doesn't run at all. The error fixed in patch1 does not come back.
// - patch3: types.ts is broken again, and app.ts has its error again.
// - patch4: other.js changes. The error of patch3 is still reported.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './other.js'],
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
