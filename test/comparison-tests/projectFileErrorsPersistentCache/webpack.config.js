var path = require('path');

// Each patch is built by a new compiler. types.ts (only a type is imported
// from it) and other.ts (nothing imports it) have no webpack module to keep
// their errors in webpack's persistent cache.
// - patch0, patch3, patch5: nothing changes, so every module comes from the
//   cache and ts-loader doesn't run. Both errors, then one, then none.
// - patch1: b.ts is built, so ts-loader runs. Each error is reported once.
// - patch2: other.ts is mended, and its error goes.
// - patch4: types.ts is mended.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './b.ts'],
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
