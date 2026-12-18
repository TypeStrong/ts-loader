// b.ts is compiled by ts-loader in the first build. other.ts, which the
// tsconfig lists and webpack doesn't bundle, imports a type from it.
// - patch0: app.ts stops importing b.ts, so webpack no longer compiles it.
// - patch1: b.ts changes in a way that breaks other.ts. TypeScript has to see
//   the change, although ts-loader is not given the file again.
// - patch2: b.ts changes back.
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
            { test: /\.ts$/, loader: 'ts-loader' }
        ]
    }
}
