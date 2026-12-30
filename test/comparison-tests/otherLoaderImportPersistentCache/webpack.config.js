var path = require('path');

// value-loader runs before ts-loader and changes dep.ts, so TypeScript only
// has the text webpack compiled from ts-loader: on disk, `value` is a string.
// - patch0: app.ts changes, and a new compiler restores the module of dep.ts
//   from webpack's persistent cache, without running the loaders. app.ts
//   still gets `value` with the type it was compiled with, a number: there
//   is no error.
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
            { test: /\.ts$/, loader: 'ts-loader' },
            { test: /dep\.ts$/, enforce: 'pre', loader: './value-loader.js' }
        ]
    }
}
