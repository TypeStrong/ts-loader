// add-banner-loader.js runs before ts-loader. It reads banner.txt, and tells
// webpack that banner.ts depends on it. ts-loader adds the files TypeScript says
// banner.ts depends on, and must not drop the one the other loader added.
// - patch0: banner.txt changes, and so does unrelated.ts, so that there is a
//   rebuild either way. banner.ts, which doesn't import unrelated.ts, is
//   compiled again, with the new banner.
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
            { test: /\.ts$/, loader: 'ts-loader' },
            { test: /banner\.ts$/, enforce: 'pre', loader: './add-banner-loader.js' }
        ]
    }
}
