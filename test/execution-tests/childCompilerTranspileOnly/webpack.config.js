const webpack = require('webpack');

// webpack 4 has it under this name.
const EntryPlugin = webpack.EntryPlugin || webpack.SingleEntryPlugin;

// worker.ts is compiled in a child compiler, by a ts-loader with transpileOnly,
// which checks no types. It is in the project of the main compiler's
// ts-loader, which compiles app.ts: that one has to report the error in it, as
// a project file that it doesn't bundle. The errors of the child compilation,
// which should have none, are put on the main one, which is the one the test
// harness looks at: once the build is done, or the main compiler's ts-loader
// would take them for its own.
class CompileWorkerInChildCompiler {
    apply(compiler) {
        let workerErrors = [];
        compiler.hooks.make.tapAsync('CompileWorkerInChildCompiler', (compilation, callback) => {
            compilation
                .createChildCompiler('worker', { filename: 'worker.js' }, [
                    new EntryPlugin(compiler.context, './worker.ts', 'worker')
                ])
                .runAsChild((err, _entries, workerCompilation) => {
                    if (!err) {
                        workerErrors = workerCompilation.errors;
                    }
                    callback(err);
                });
        });
        compiler.hooks.done.tap('CompileWorkerInChildCompiler', stats => {
            stats.compilation.errors.push(...workerErrors);
        });
    }
}

module.exports = {
    mode: 'development',
    entry: './app.ts',
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /app\.ts$/, loader: 'ts-loader' },
            {
                test: /worker\.ts$/,
                loader: 'ts-loader',
                options: { instance: 'worker', transpileOnly: true }
            }
        ]
    },
    plugins: [new CompileWorkerInChildCompiler()]
}

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': require('path').join(__dirname, "../../../index.js") } }
