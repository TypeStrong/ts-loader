var path = require('path');

// value-loader runs before ts-loader and changes dep.ts, so TypeScript only
// has the text webpack compiled from ts-loader. dep.ts imports a.ts, which
// imports b.ts, and gives `value` the type of what b.ts exports.
// - patch0: b.ts changes that type, and a new compiler builds a.ts and b.ts
//   and restores the modules of dep.ts and app.ts from webpack's persistent
//   cache. dep.ts is checked again, as the change reaches it, and its new
//   error is reported.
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
