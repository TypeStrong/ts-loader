var path = require('path');

// app.ts and a.ts import each other, so there is no module of ts-loader's
// that none of them imports. other.ts (nothing imports it) has no webpack
// module, and its errors are still kept for webpack's persistent cache: with
// the first module by name.
// - patch0: nothing changes. A new compiler takes every module from the
//   cache, with the error.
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
