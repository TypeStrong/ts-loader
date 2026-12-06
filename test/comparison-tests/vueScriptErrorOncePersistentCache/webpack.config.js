var path = require('path');

// As vueScriptErrorOnceWatch, with the modules restored from webpack's
// persistent cache.
// - patch0: other.ts changes, so ts-loader runs, with both modules of the
//   script restored from the cache. The script's error is still reported
//   once, on the module that was compiled.
const options = { appendTsSuffixTo: [/\.vue$/] };

module.exports = {
    mode: 'development',
    entry: ['./component.vue', './other.ts'],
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
