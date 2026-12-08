// reportFiles chooses among source files. An error in the compiler options is in
// none of them, and is reported whatever the patterns are.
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
                    reportFiles: [ 'src/**/*.ts' ]
                }
            }
        ]
    }
}

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': require('path').join(__dirname, "../../../index.js") } }
