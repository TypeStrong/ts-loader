// As vueShimImportErrorWatch, with no `.vue` file and no option: data.txt is
// turned into TypeScript by another loader and compiled by ts-loader, which
// gives it to TypeScript under a name it makes up. The declaration in
// shims.d.ts answers the import of data.txt when app.ts is compiled, before
// data.txt is, and app.ts reads a property that only the declaration has. It
// also has an error that has nothing to do with the import.
// - The first build reports that error and nothing about the import.
// - patch0: other.ts changes. The same: app.ts is not checked again for
//   having an error, which would answer its import with what was made of
//   data.txt.
module.exports = {
    mode: 'development',
    // One module at a time, so that the errors come in the same order each run.
    parallelism: 1,
    entry: ['./app.ts', './other.ts'],
    output: {
        filename: 'bundle.js'
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$|\.txt$/, loader: 'ts-loader' },
            { test: /\.txt$/, enforce: 'pre', loader: './txt-to-typescript.js' }
        ]
    }
}
