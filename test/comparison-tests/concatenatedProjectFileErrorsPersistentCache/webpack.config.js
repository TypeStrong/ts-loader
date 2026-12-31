var path = require('path');

// In production mode webpack joins app.ts, a.ts and d.ts into one
// concatenated module. other.ts (nothing imports it) has no module, so a.ts
// keeps a copy of its errors for webpack's persistent cache. webpack's stats
// count the errors of a concatenated module (`[1 error]`) from those its
// modules had when it was made, which is before ts-loader gives a.ts the
// copies or takes them away. Each patch is built by a new compiler.
// - patch0: d.ts changes, and other.ts no longer fits it. a.ts comes from the
//   cache, and the concatenated module counts the copy it is given.
// - patch1: every module comes from the cache, with the error.
// - patch2: d.ts is mended. a.ts comes from the cache with the copy, which is
//   taken away: the concatenated module counts no error.
// - patch3: every module comes from the cache, with no error.
module.exports = {
    mode: 'production',
    entry: './app.ts',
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
