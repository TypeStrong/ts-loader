var path = require('path');

// As vueShimImportPersistentCache, with a file that another loader changes
// before ts-loader (dep.ts, by value-loader) as the one that imports
// component.vue. The declaration in shims-vue.d.ts answers that import, as
// dep.ts is compiled before the script it imports, and dep.ts reads a
// property that only the declaration has. The first build has no error.
// - patch0: other.ts changes, and a new compiler restores app.ts, dep.ts and
//   the modules of component.vue from webpack's persistent cache.
// - patch1: app.ts changes, with dep.ts and the modules of component.vue
//   restored.
// Neither has an error either: dep.ts is checked again, with the text
// webpack compiled, before TypeScript is given the script of component.vue
// again, so its import keeps the declared type.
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
            { test: /\.vue$/, resourceQuery: { not: [/vue/] }, loader: './facade-loader.js' },
            { test: /dep\.ts$/, enforce: 'pre', loader: './value-loader.js' }
        ]
    }
}
