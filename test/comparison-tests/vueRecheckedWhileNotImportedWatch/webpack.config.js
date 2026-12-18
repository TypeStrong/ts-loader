// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file. The template has a
// type error that depends on deep.ts, which it reaches through types.ts.
// - patch0: app.ts stops importing component.vue.
// - patch1: deep.ts changes. The template is checked again, while it has no
//   module.
// - patch2: app.ts imports component.vue again. webpack brings the modules
//   back from its cache without running the loaders, and the error found in
//   patch1 is reported on the template's.
const options = { appendTsSuffixTo: [/\.vue$/] };

module.exports = {
    mode: 'development',
    entry: ['./app.ts', './types.ts'],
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
