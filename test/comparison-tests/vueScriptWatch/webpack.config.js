// As vue-loader does, the script of component.vue reaches ts-loader as a
// request for that file with a query. TypeScript knows it as component.vue.ts,
// a name that is no file.
// - patch0: app.ts starts importing the component. webpack must not have
//   been given component.vue.ts to watch: it would have reported it removed
//   after the first build, and TypeScript would no longer find it.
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
