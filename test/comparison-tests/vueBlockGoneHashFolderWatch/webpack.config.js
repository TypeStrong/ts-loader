// As vueBlockGoneWatch, with component.vue in a folder with `#` in its name.
// webpack writes that `#` as `\0#` in a module's `resource`, ahead of the
// query that says which block it is, so the resource is not the path of the
// file followed by the query.
// - patch0: component.vue loses its template. ts-loader works out that the
//   block has gone from the requests of the modules, and takes it away from
//   TypeScript. other.ts can no longer find it.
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
