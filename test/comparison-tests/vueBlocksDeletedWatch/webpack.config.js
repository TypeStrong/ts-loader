// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file. The template has a
// type error, and `declaration` is on.
// - first build: the template is part of component.vue, not a file with
//   declarations of its own: there is no component.vue.template.d.ts.
// - patch0: component.vue is deleted. Its template has to go with it, and
//   its error too.
// - patch1: another file changes. TypeScript still has what ts-loader gave
//   it for the template, and must not find it again.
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
