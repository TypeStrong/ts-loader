// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file. The template has a
// type error.
// - first build: the error is reported under the file's name, not one made
//   up for the template.
// - patch0: types.ts changes, so the template is checked again without being
//   compiled: its error is still under the same name.
// - patch1: app.ts stops importing component.vue, so no module asks for the
//   template: its error is not reported...
// - patch2: ...until app.ts imports component.vue again. webpack brings the
//   template's module back from its cache without running the loaders, so
//   ts-loader has to have kept what it knew of it.
// - patch3: component.vue loses its template. Nothing asks for that block
//   any more, and its error goes.
// - patch4: another file changes; the error stays gone.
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
