var path = require('path');

// lib and common are linked into node_modules, and tsconfig.json doesn't
// include them, so their files are compiled as roots of the synthetic
// program. common/index.ts imports mid.ts, which imports util.ts, and gives
// `label` the type of what util.ts exports.
// - patch0: util.ts changes that type, and a new compiler builds util.ts and
//   mid.ts and takes the module of common/index.ts from webpack's persistent
//   cache. Nothing compiles it, so nothing made it a root again: it is made
//   one after the first check, the change reaches it, and its new error is
//   reported.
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
