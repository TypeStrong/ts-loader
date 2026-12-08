// Writing a file's declarations can fail where checking the file doesn't: the
// anonymous class that anonymous.ts exports has a private member, which a
// declaration file has no way to write (TS4094). tsc reports it, and so does
// ts-loader.
// - patch0: unrelated.ts changes. anonymous.ts is neither compiled nor checked
//   again, and its error is still reported.
// - patch1: anonymous.ts names the class, and the error goes.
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
