var path = require('path');

// With `declaration`, the .d.ts files are assets of every build, also of one
// that compiles nothing. unbundled.ts is a project file that no module is of,
// and its declarations follow b.ts. They are kept with the module of a.ts.
// - patch0: nothing ts-loader compiles changes, so a new compiler takes every
//   module from webpack's persistent cache and ts-loader doesn't run. The
//   .d.ts files come from the cache with the modules.
// - patch1: b.ts changes and is built. The module of a.ts is taken from the
//   cache with the unbundled.d.ts of before, which is replaced.
// - patch2: nothing changes again, and the unbundled.d.ts of patch1 is
//   restored.
// - patch3: only unbundled.ts changes. No module is of it, so a.ts is built
//   again for it, or its .d.ts file would be the one of patch1.
// - patch4: only data.json changes, which unbundled.ts imports and which has
//   no .d.ts file of its own. a.ts is built again for it too.
module.exports = {
    mode: 'development',
    entry: ['./a.ts', './b.ts'],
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
