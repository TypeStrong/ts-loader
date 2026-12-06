var path = require('path');

// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file. TypeScript knows them
// under names ts-loader made up, and only has their text from ts-loader.
// - patch0: app.ts changes, and a new compiler restores the modules of
//   component.vue from webpack's persistent cache, without running the
//   loaders. app.ts still finds the script it imports, with its type: the
//   new error is about that type, and is not "Cannot find module". The
//   script's own error is still reported, once.
// - patch1: other.ts changes, and app.ts is restored from the cache too. The
//   errors are those of patch0.
const options = { appendTsSuffixTo: [/\.vue$/] };

module.exports = {
    mode: 'development',
    // One module at a time, so that the errors come in the same order each run.
    parallelism: 1,
    entry: ['./app.ts', './other.ts'],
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
