var path = require('path');

// value-loader runs before ts-loader and changes dep.ts, so TypeScript only
// has the text webpack compiled from ts-loader. dep.ts gets the type of
// `value` from models.ts through types.ts, by type-only imports, so neither
// is a module and webpack does not build dep.ts again when models.ts changes.
// - patch0: models.ts changes that type and other.ts changes, and a new
//   compiler builds other.ts; the module of dep.ts comes from webpack's
//   persistent cache. dep.ts is checked again all the same, with the text
//   webpack compiled, and its new error is reported. app.ts is built too: it
//   is the module ts-loader keeps the errors of files without a module with,
//   and so depends on models.ts.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './other.ts'],
    output: {
        filename: 'bundle.js'
    },
    cache: {
        type: 'filesystem',
        cacheDirectory: path.join(__dirname, '.cache')
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader' },
            { test: /dep\.ts$/, enforce: 'pre', loader: './value-loader.js' }
        ]
    }
}
