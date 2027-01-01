// With the `compilerOptions` loader option, nothing is checked while
// tsconfig.json can't be used. stale.ts, which webpack doesn't bundle, has an
// error throughout.
// - patch0 breaks tsconfig.json. The error of stale.ts isn't reported beside
//   the config's: nothing is checked then, so it would stay if stale.ts were
//   mended.
// - patch1 puts an error in other.ts, which webpack doesn't bundle either
// - patch2 mends tsconfig.json, and both errors are reported
// - patch3 breaks tsconfig.json again and saves only other.ts. webpack builds
//   no module, and the config's error is still reported.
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
