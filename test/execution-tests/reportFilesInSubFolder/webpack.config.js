// The reportFiles patterns are relative to webpack's context, not to the folder
// of the file being compiled: src/leaf.ts, which imports nothing, is checked only
// when it is compiled, and its error is one the patterns ask for.
module.exports = {
    mode: 'development',
    entry: './src/app.ts',
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            {
                test: /\.ts$/, loader: 'ts-loader', options: {
                    reportFiles: [ 'src/**/*.ts', '!src/skip.ts' ]
                }
            }
        ]
    }
}

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': require('path').join(__dirname, "../../../index.js") } }
