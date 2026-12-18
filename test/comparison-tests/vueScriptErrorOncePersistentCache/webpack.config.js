var path = require('path');

// As vueScriptErrorOnceWatch, with the modules restored from webpack's
// persistent cache, which keeps a module's errors and not the compilation's.
// The module that compiles the script also has an error from another loader.
// - patch0: a file ts-loader doesn't compile changes, and a new compiler
//   restores every other module from the cache. ts-loader isn't called at
//   all, so the cache has to hold the script's error, once.
// - patch1: other.ts changes, so ts-loader runs, with both modules of the
//   script restored from the cache. The script's error is still reported
//   once. (other.js changes again too: webpack doesn't trust the cache for a
//   file changed as recently as patch0 changed it.)
const options = { appendTsSuffixTo: [/\.vue$/] };

module.exports = {
    mode: 'development',
    entry: ['./component.vue', './other.ts', './other.js'],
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
            { test: /\.vue$/, resourceQuery: /vue/, loader: './pitcher-loader.js' },
            { test: /\.ts$/, loader: 'ts-loader', options },
            { test: /\.vue$/, resourceQuery: /vue/, loader: 'ts-loader', options },
            { test: /\.vue$/, resourceQuery: /vue/, enforce: 'pre', loader: './block-loader.js' },
            { test: /\.vue$/, resourceQuery: { not: [/vue/] }, loader: './facade-loader.js' }
        ]
    }
}
