var path = require('path');

// extra.ts and user.ts are entries that tsconfig.json doesn't include, so
// they are compiled in the synthetic program. extra.ts declares a global
// that user.ts uses.
// - patch0: user.ts changes, and a new compiler builds it and takes the
//   module of extra.ts from webpack's persistent cache. Nothing compiles
//   extra.ts, so the program user.ts is compiled in doesn't have its
//   declaration: extra.ts is made a root after the first check, user.ts is
//   checked again, and no TS2304 is reported for the global.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './extra.ts', './user.ts'],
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
