// lib and common are linked into node_modules, and tsconfig.json doesn't
// include them, so their files are compiled in the synthetic program. So is
// extra.ts, an entry that tsconfig.json doesn't include either, and its
// `declare global` is one that only the synthetic program has.
// common/index.ts uses that global. The primary program has common/index.ts
// too, as an external library's file, and not extra.ts: checked there at the
// end of the build, the file got a TS2304 that its compile didn't.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './extra.ts'],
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
