// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file. other.ts takes a type
// from the template, by the name TypeScript has it under.
// - patch0: component.vue loses its template. Nothing compiles that block
//   again, and nothing says it has gone: ts-loader has to work out that it
//   has, and take it away from TypeScript. other.ts can no longer find it.
// - patch1: another file changes; the template stays gone.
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
