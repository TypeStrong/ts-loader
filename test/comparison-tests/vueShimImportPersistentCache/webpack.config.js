var path = require('path');

// As vueImportPersistentCache, in a project that declares what an import of
// a .vue file is (shims-vue.d.ts), as vue-loader's users do. The declaration
// answers the import of component.vue in app.ts, and the import of child.vue
// in the script of component.vue: each is compiled before the script it
// imports. Both read a property that only the declaration has, and the first
// build has no error.
// - patch0: other.ts changes, and a new compiler restores app.ts and the
//   modules of both .vue files from webpack's persistent cache.
// - patch1: app.ts changes, with the modules of both .vue files restored.
// Neither has an error either: what answers an import does not depend on
// what came from the cache.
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
