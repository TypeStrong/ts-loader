var path = require('path');

// lib and common are linked into node_modules, and tsconfig.json doesn't
// include them, so their files are compiled as roots of the synthetic
// program. value-loader runs before ts-loader and changes common/index.ts,
// so TypeScript only has the text webpack compiled from ts-loader.
// common/index.ts imports mid.ts, which imports util.ts, and gives `label`
// the type of what util.ts exports.
// - patch0: util.ts changes that type, and a new compiler builds util.ts and
//   mid.ts and restores the module of common/index.ts from webpack's
//   persistent cache. It is made a root again, so the change reaches it, and
//   its new error is reported.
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
            { test: /common[\\/]index\.ts$/, enforce: 'pre', loader: './value-loader.js' }
        ]
    }
}
