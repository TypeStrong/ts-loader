// vue-loader makes two modules of a block's request, both with the block's
// resource: its pitcher's, which only re-exports the other, and the one the
// loaders compile. The script's error has to be reported once, on the module
// that was compiled, not once for each of them.
// - patch0: types.ts changes and the error goes.
// - patch1: types.ts changes back, and the error is reported once again.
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
            { test: /\.vue$/, resourceQuery: /vue/, loader: './pitcher-loader.js' },
            { test: /\.ts$/, loader: 'ts-loader', options },
            { test: /\.vue$/, resourceQuery: /vue/, loader: 'ts-loader', options },
            { test: /\.vue$/, resourceQuery: /vue/, enforce: 'pre', loader: './block-loader.js' },
            { test: /\.vue$/, resourceQuery: { not: [/vue/] }, loader: './facade-loader.js' }
        ]
    }
}
