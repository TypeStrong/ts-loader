// thing.custom is compiled by ts-loader though it has no TypeScript
// extension, and without appendTsSuffixTo. TypeScript knows it as
// thing.custom.ts, a name ts-loader makes up. Its error has to be reported
// once, under the file's own name, and to go when it is fixed.
// - patch0: an unrelated file changes. The error is still reported once.
// - patch1: the file changes and keeps its error.
// - patch2: the error is fixed.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './thing.custom'],
    output: {
        filename: 'bundle.js'
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$|\.custom$/, loader: 'ts-loader' }
        ]
    }
}
