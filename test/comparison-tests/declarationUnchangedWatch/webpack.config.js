// A declaration file whose text hasn't changed is not written again on a
// rebuild: webpack is given the asset it wrote before, which it lists as
// cached and leaves on disk as it is. Given a new asset with the same text,
// webpack would write the file again, on every rebuild, for every file.
// - patch0: the body of dep.ts changes and its declarations don't. No
//   declaration file is emitted.
// - patch1: the signature of greet in dep.ts changes. dep.d.ts is emitted.
//   app.ts is checked again as a dependant, but its declarations are the
//   same, so app.d.ts is not; nor is other.d.ts, which nothing touched.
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
