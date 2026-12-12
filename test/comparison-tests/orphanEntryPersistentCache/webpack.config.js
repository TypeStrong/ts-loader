var path = require('path');

// extra.ts is an entry that tsconfig.json doesn't include, so it and the
// files it imports are compiled in the synthetic program. extra.ts imports
// mid.ts, which imports dep.ts, and gives `extra` the type of what dep.ts
// exports.
// - patch0: dep.ts changes that type, and a new compiler builds dep.ts and
//   mid.ts and takes the module of extra.ts from webpack's persistent cache.
//   Nothing compiles extra.ts, so it was in no program: it is made a root
//   after the first check, the change reaches it, and its new error is
//   reported.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './extra.ts'],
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
