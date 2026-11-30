// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file. The script has a type
// error.
// - patch0: app.ts stops importing component.vue. TypeScript still has what
//   ts-loader gave it for the script, which nothing keeps up to date now: its
//   error is not reported, as a template's isn't.
// - patch1: app.ts imports it again. webpack brings the modules back from its
//   cache without running the loaders, and the error is reported.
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
