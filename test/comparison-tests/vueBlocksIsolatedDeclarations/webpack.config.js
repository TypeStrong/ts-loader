// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file. With transpileOnly,
// `isolatedDeclarations` has each file's declarations emitted as it is
// compiled: component.vue.d.ts is the script's, and the template must not
// be emitted to that same name.
const options = { appendTsSuffixTo: [/\.vue$/] };

module.exports = {
    mode: 'development',
    entry: './app.ts',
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
