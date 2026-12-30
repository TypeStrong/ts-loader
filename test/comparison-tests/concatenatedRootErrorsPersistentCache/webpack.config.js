var path = require('path');

// In production mode webpack joins app.ts, util.ts and types.ts into one
// concatenated module, with app.ts as its root. webpack takes the root out of
// the modules of the build and lists the concatenated module in its place, so
// ts-loader has to look for app.ts inside that one: a type error that is not
// put on the module of app.ts is not in webpack's persistent cache, and a
// build that takes app.ts from there, and in which ts-loader doesn't run,
// reports nothing. Each patch is built by a new compiler.
// - patch0: other.js changes, which ts-loader has nothing to do with. The
//   error of the first build, in which webpack built app.ts, is still
//   reported.
// - patch1: types.ts is fixed, and the error goes.
// - patch2: other.js changes. The error does not come back.
// - patch3: types.ts is broken again. webpack doesn't build app.ts, and
//   ts-loader finds its error at the end of the build.
// - patch4: other.js changes. The error of patch3 is still reported.
module.exports = {
    mode: 'production',
    entry: ['./app.ts', './other.js'],
    output: {
        filename: 'bundle.js'
    },
    optimization: {
        // The test compares bundle.js after every build, so it has to be
        // written when there is an error too, and in a form that can be read.
        emitOnErrors: true,
        minimize: false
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
