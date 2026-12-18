// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file. Each has a type error.
// The tsconfig only lists app.ts, so the script is a file of the program
// for as long as app.ts imports it.
// - patch0: app.ts stops importing component.vue, and the script leaves the
//   program as well as the build.
// - patch1: app.ts imports it again. webpack brings both modules back from
//   its cache without running the loaders. ts-loader has to know the script
//   as the module's file still: each error is reported once, on its module.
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
