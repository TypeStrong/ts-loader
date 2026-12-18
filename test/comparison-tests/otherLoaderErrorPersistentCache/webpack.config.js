var path = require('path');

// a.ts has a type error, and its module an error from another loader too.
// webpack's persistent cache keeps a module's errors and not the
// compilation's, so the type error has to be on the module all the same.
// - patch0: a file ts-loader doesn't compile changes, and a new compiler
//   restores every other module from the cache. ts-loader isn't called at
//   all, and both errors are still reported.
// - patch1: other.ts changes, so ts-loader runs, with a.ts restored from the
//   cache. (other.js changes again too: webpack doesn't trust the cache for
//   a file changed as recently as patch0 changed it.)
module.exports = {
    mode: 'development',
    entry: ['./a.ts', './other.ts', './other.js'],
    output: { filename: 'bundle.js' },
    cache: { type: 'filesystem', cacheDirectory: path.join(__dirname, '.cache') },
    resolve: { extensions: ['.ts', '.js'] },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader' },
            { test: /a\.ts$/, enforce: 'pre', loader: './lint-loader.js' }
        ]
    }
}
