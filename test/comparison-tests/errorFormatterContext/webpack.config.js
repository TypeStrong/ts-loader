module.exports = {
    mode: 'development',
    entry: './src/app.ts',
    output: {
        filename: 'bundle.js'
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            {
                test: /\.ts$/, loader: 'ts-loader', options: {
                    errorFormatter: function contextErrorFormatter(error) {
                        return `TS${error.code} in ${error.file}, context: ${error.context}`;
                    }
                }
            }
        ]
    }
}
