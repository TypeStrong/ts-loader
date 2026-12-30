// The project has allowJs and checkJs, and the rule for ts-loader is for .ts
// files only, so webpack bundles util.js without ts-loader ever seeing it. It
// is a file of the project all the same, and tsc reports the type error in it.
// - patch0: util.js is fixed, and its error goes.
// - patch1: util.js is broken another way, and that is reported.
// - patch2: app.ts no longer imports util.js, so it is no longer a file of the
//   project, and tsc finds nothing wrong. webpack still bundles it, for
//   legacy.js, but its error is not reported any more.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './legacy.js'],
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
