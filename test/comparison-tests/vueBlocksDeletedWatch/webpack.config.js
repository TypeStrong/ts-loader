// As vue-loader does, the script and the compiled template of component.vue
// both reach ts-loader, as requests for the same file. The template has a
// type error, and `declaration` is on (into another folder: a component.vue.d.ts
// beside app.ts would answer its import once component.vue has gone).
// - first build: the template is part of component.vue, not a file with
//   declarations of its own: there is no component.vue.template.d.ts.
// - patch0: component.vue is deleted. Its template has to go with it, and
//   its error too; app.ts, which still imports it, has to be told in this
//   same build that it has gone.
// - patch1: app.ts stops importing it.
// - patch2: app.ts changes again. TypeScript still has what ts-loader gave
//   it for the component, and must not find it again.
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
