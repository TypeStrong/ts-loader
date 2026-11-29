// extra.ts is outside the tsconfig, and reaches webpack through other.js.
// - patch0: extra.ts is deleted, and other.js no longer asks for it.
// - patch1: both are put back. extra.ts has to be in the program of files
//   outside the tsconfig again, not just compiled...
// - patch2: ...or it is not found as a dependant when shared.ts, which it
//   only imports a type from, changes that type.
module.exports = {
    mode: 'development',
    entry: { bundle: './app.ts', plain: './other.js' },
    output: {
        filename: '[name].js'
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
