var fs = require('fs');
var path = require('path');

// The module of a.ts holds the declarations of unbundled.ts, which follow
// b.ts. Each patch is built by a new compiler.
// - patch0: a.ts is no longer an entry, and b.ts changes. The module of b.ts
//   now holds unbundled.d.ts; the one of a.ts stays in the cache as it was.
// - patch1: a.ts is an entry again and no file changes. Its module is built
//   again, or webpack would emit its old unbundled.d.ts beside the new one
//   and report a conflict.
module.exports = {
    mode: 'development',
    entry: function () {
        return JSON.parse(fs.readFileSync(path.join(__dirname, 'entries.json'), 'utf8'));
    },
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
