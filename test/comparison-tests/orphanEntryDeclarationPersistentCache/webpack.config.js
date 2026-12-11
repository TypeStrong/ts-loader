var path = require('path');

// extra.ts is an entry that tsconfig.json doesn't include, so it and the
// files it imports are compiled in the synthetic program. With `declaration`,
// each gets its .d.ts file.
// - patch0: dep.ts changes, and a new compiler builds dep.ts and mid.ts and
//   takes the module of extra.ts from webpack's persistent cache. Nothing
//   compiles extra.ts, so it was in no program and its .d.ts file was not
//   emitted: it is made a root after the first check, and extra.d.ts is
//   among the assets again.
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
