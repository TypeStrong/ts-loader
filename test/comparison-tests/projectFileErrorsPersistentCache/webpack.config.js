var path = require('path');

// Each patch is built by a new compiler. Two files of the project have no
// webpack module, and so no module to keep their errors in webpack's
// persistent cache: types.ts, which app.ts imports only a type from, and
// other.ts, which nothing imports. ts-loader keeps a copy of their errors
// with one of its modules.
// - patch0: no source file changes. Every module comes from the cache and
//   ts-loader doesn't run. Both errors are reported, from the cache.
// - patch1: b.ts changes and is built, so ts-loader runs. app.ts stays cached,
//   with the copies. Each error is reported once.
// - patch2: other.ts is mended. No module depends on it but the one keeping
//   the copies, which is built again. Only the error in types.ts is left.
// - patch3: no source file changes. The error in types.ts is reported from
//   the cache, and the one other.ts had is not.
// - patch4: types.ts is mended. No error is left.
// - patch5: no source file changes, and no error comes from the cache.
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
