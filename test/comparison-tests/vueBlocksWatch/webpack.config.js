// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file.
// - patch0: app.ts starts importing the component, once both blocks are
//   known. The import has to mean the script, though the template was
//   compiled after it: no "has no default export" error.
// - patch1: the script changes. Its module has to be rebuilt though ts-loader
//   knows the file under a name with .ts appended, and app.ts gets an error
//   about the new type.
const options = { appendTsSuffixTo: [/\.vue$/] };

module.exports = {
    mode: 'development',
    entry: ['./component.vue', './app.ts'],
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
