var path = require('path');

// As orphanEntryPersistentCache, with a fragment on the request of extra.ts,
// the entry that tsconfig.json doesn't include. webpack keeps the fragment in
// the module's `resource`, which is therefore not the path of the file.
// - patch0: dep.ts changes the type of what extra.ts gives `extra`, and a new
//   compiler takes the module of extra.ts from webpack's persistent cache.
//   extra.ts is made a root of the synthetic program by its path, without
//   the fragment, and its new error is reported.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './extra.ts#fragment'],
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
