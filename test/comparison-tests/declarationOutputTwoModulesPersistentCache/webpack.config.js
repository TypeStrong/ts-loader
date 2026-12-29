var fs = require('fs');
var path = require('path');

// ./dep.ts and ./dep.ts?copy are two webpack modules of one file. Each patch
// is built by a new compiler.
// - patch0: only ./dep.ts?copy is an entry, and c.ts changes, which changes
//   dep.d.ts. The cached module of ./dep.ts is not in this build.
// - patch1: both are entries and no file changes, so both modules come from
//   the cache. Only the module of ./dep.ts stores dep.d.ts. If both did,
//   their copies would differ and webpack would report a conflict.
//   Known limit: the dep.d.ts emitted here is from before c.ts changed.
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
