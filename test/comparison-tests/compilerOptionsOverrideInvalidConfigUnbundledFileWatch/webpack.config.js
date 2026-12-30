// With the `compilerOptions` loader option, tsconfig.json is parsed by
// ts-loader and no file is compiled or checked while it can't be used. A file
// webpack doesn't bundle (other.ts) that changes meanwhile is only checked by
// the end-of-build recheck, which has to do so once the config can be used
// again:
//
// - patch0 breaks tsconfig.json
// - patch1 puts an error in other.ts
// - patch2 mends tsconfig.json, and the error in other.ts is reported
//
// patch0 and patch2 change app.ts too: webpack 5 doesn't watch tsconfig.json.
// patch1 doesn't, so other.ts has to be watched still for it to be built.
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
