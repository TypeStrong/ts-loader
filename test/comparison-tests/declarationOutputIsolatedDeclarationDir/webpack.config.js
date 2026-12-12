// With transpileOnly and isolatedDeclarations each declaration file is made
// from its source file alone. It still goes where tsc puts it: into
// declarationDir, laid out as the sources are from the folder of tsconfig.json
// when the config has no rootDir.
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
