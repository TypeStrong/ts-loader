// As vueShimImportPersistentCache, in watch mode and with an error in app.ts
// that has nothing to do with its import of component.vue. The declaration in
// shims-vue.d.ts answers that import when app.ts is compiled, before the
// script of component.vue, and app.ts reads a property that only the
// declaration has.
// - The first build reports the error in app.ts and nothing about the import.
// - patch0: other.ts changes. The same: app.ts is not checked again for
//   having an error, which would answer its import with the script.
const options = { appendTsSuffixTo: [/\.vue$/] };

module.exports = {
    mode: 'development',
    // One module at a time, so that the errors come in the same order each run.
    parallelism: 1,
    entry: ['./app.ts', './other.ts'],
    output: {
        filename: 'bundle.js'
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
