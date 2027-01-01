var path = require('path');

// One compiler, watching, with webpack's persistent cache. other.ts (nothing
// imports it) has no webpack module, so app.ts keeps its errors and has it in
// its snapshot, whose files webpack watches. Not a.ts, though it is the first
// by name: app.ts imports it, and ts-loader checks all that imports a module
// that webpack builds. Nothing of ts-loader's imports app.ts: index.js isn't
// its module, and the export that app.ts reads is its own.
// - patch0, patch2: b.ts changes. app.ts isn't built, and other.ts isn't
//   taken for a file that has gone.
// - patch1: other.ts is mended, so app.ts is built and the error goes.
module.exports = {
    mode: 'development',
    entry: ['./index.js', './b.ts'],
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
