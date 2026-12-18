// tsc compiles this project without an error. With transpileOnly each file is
// transformed on its own, and TypeScript then takes the folder of that one file
// for the folder the project's files share: for lib/a.ts it gave TS5011, which
// asks for a rootDir the project doesn't need.
module.exports = {
    mode: 'development',
    entry: './app.ts',
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader' }
        ]
    }
}

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': require('path').join(__dirname, "../../../index.js") } }
