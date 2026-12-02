module.exports = {
    mode: 'development',
    entry: './app.ts',
    resolve: {
        extensions: ['.ts', 'tsx', '.js']
    },
    module: {
        rules: [
            { 
                test: /\.tsx?$/, loader: 'ts-loader', options: {
                    reportFiles: [ '**/*.ts', '!skip.ts' ]
                }
            }
        ]
    }
}

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': require('path').join(__dirname, "../../../index.js") } }
