// b.ts is compiled by ts-loader in the first build, then deleted. other.ts,
// which the tsconfig lists and webpack doesn't bundle, still imports it.
// - patch0: b.ts is deleted and app.ts stops importing it: other.ts can't
//   find it.
// - patch1: app.ts changes. The error stays.
// - patch2: other.ts changes, so it is checked again. b.ts is still gone, so
//   the error stays.
// - patch3: b.ts is put back, with nothing bundling it. The error goes.
// - patch4: b.ts changes on disk in a way that breaks other.ts.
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
