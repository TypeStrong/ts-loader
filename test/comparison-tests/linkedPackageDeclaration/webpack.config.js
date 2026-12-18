// lib and common are linked into node_modules, and tsconfig.json doesn't
// include them, so their files are compiled in the synthetic program. With
// `declaration`, each gets its .d.ts file like any other file ts-loader
// compiles, as in ts-loader 9. The primary program has them as an external
// library's files, and emits nothing for those.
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
