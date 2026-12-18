var path = require('path');

// As vue-loader does, the script and the compiled template of each .vue file
// reach ts-loader as requests for that file with a query. Each of the four
// blocks has a type error. suffixed.vue is matched by appendTsSuffixTo and
// plain.vue is not.
// - patch0: a file ts-loader doesn't compile changes, and a new compiler
//   restores every other module from webpack's persistent cache. ts-loader
//   isn't called at all, so the cache has to hold all four errors: it keeps a
//   module's errors, and not the compilation's.
// - patch1: app.ts changes, so ts-loader runs, with the blocks restored from
//   the cache. Their errors are still reported, once each. (other.js changes
//   again too: webpack doesn't trust the cache for a file changed as recently
//   as patch0 changed it, so whether it would be restored comes down to timing.)
const options = { appendTsSuffixTo: [/suffixed\.vue$/] };

module.exports = {
    mode: 'development',
    // One module at a time, so that the errors come in the same order each run.
    parallelism: 1,
    entry: ['./suffixed.vue', './plain.vue', './app.ts', './other.js'],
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
            { test: /\.ts$/, loader: 'ts-loader', options },
            { test: /\.vue$/, resourceQuery: /vue/, loader: 'ts-loader', options },
            { test: /\.vue$/, resourceQuery: /vue/, enforce: 'pre', loader: './block-loader.js' },
            { test: /\.vue$/, resourceQuery: { not: [/vue/] }, loader: './facade-loader.js' }
        ]
    }
}
