const webpack = require('webpack');

// helper.ts has an error. At first no module is made from it, and the main
// compiler's ts-loader reports it, as a project file that it doesn't bundle.
// The patch has worker.ts import it, which a child compiler builds: the child
// compiler's ts-loader reports it from then on, and the main compiler's has
// to stop, or the error it had for the file would be listed for good.
class CompileWorkerInChildCompiler {
    apply(compiler) {
        compiler.hooks.make.tapAsync('CompileWorkerInChildCompiler', (compilation, callback) => {
            compilation
                .createChildCompiler('worker', { filename: 'worker.js' }, [
                    new webpack.EntryPlugin(compiler.context, './worker.ts', { name: 'worker' })
                ])
                .runAsChild(callback);
        });
    }
}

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
    },
    plugins: [new CompileWorkerInChildCompiler()]
}
