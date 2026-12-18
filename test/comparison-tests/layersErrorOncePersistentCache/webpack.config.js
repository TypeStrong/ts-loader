var path = require('path');

// a.ts is compiled as two modules, one in each layer. Its error has to be
// reported once, not once for each of them, also when webpack restores the
// modules from its persistent cache, which keeps a module's errors.
// - patch0: a file ts-loader doesn't compile changes, and a new compiler
//   restores every other module from the cache. ts-loader isn't called at
//   all, so the cache has to hold the error once.
// - patch1: other.ts changes, so ts-loader runs, with both modules of a.ts
//   restored from the cache. (other.js changes again too: webpack doesn't
//   trust the cache for a file changed as recently as patch0 changed it.)
module.exports = {
    mode: 'development',
    entry: {
        x: { import: './a.ts', layer: 'x' },
        y: { import: './a.ts', layer: 'y' },
        other: './other.ts',
        plain: './other.js'
    },
    experiments: { layers: true },
    output: { filename: '[name].js' },
    cache: { type: 'filesystem', cacheDirectory: path.join(__dirname, '.cache') },
    resolve: { extensions: ['.ts', '.js'] },
    module: { rules: [{ test: /\.ts$/, loader: 'ts-loader' }] }
}
