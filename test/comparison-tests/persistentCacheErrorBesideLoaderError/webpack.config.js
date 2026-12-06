var path = require('path');

// app.ts has a type error, and another loader reports an error on its module
// too. webpack's persistent cache keeps a module's errors and not the
// compilation's, so the type error has to be on the module beside the other.
// - patch0: a file ts-loader doesn't compile changes, and a new compiler
//   restores every other module from the cache. ts-loader isn't called at
//   all, and both errors are still reported.
// - patch1: other.ts changes, so ts-loader runs, with app.ts restored from
//   the cache. Both errors are reported, once each. (other.js changes again
//   too: see vueBlocksPersistentCache.)
module.exports = {
    mode: 'development',
    // One module at a time, so that the errors come in the same order each run.
    parallelism: 1,
    entry: ['./app.ts', './other.ts', './other.js'],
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
            { test: /\.ts$/, loader: 'ts-loader' },
            { test: /app\.ts$/, enforce: 'pre', loader: './lint-loader.js' }
        ]
    }
}
