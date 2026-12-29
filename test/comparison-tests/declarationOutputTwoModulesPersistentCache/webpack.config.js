var fs = require('fs');
var path = require('path');

// webpack makes one module of ./dep.ts and another of ./dep.ts?copy. Each
// patch is built by a new compiler.
// - patch0: only ./dep.ts?copy is an entry, and c.ts changes, which dep.d.ts
//   follows. The module of ./dep.ts stays in the cache as it was.
// - patch1: both are entries and no file changes, so both modules come from
//   the cache. Only the one of ./dep.ts holds dep.d.ts, or webpack would emit
//   two that differ and report a conflict. It is the one from before c.ts
//   changed, until a build compiles a file.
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
