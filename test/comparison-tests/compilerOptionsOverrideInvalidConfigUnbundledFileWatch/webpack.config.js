// With the `compilerOptions` loader option, nothing is checked while
// tsconfig.json can't be used.
// - patch0 breaks tsconfig.json
// - patch1 puts an error in other.ts, which webpack doesn't bundle
// - patch2 mends tsconfig.json, and the error in other.ts is reported
// patch0 and patch2 change app.ts too: webpack 5 doesn't watch tsconfig.json.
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
            { test: /\.ts$/, loader: 'ts-loader', options: { compilerOptions: { removeComments: true } } }
        ]
    }
}
