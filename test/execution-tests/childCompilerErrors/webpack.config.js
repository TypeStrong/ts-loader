const webpack = require('webpack');

// webpack 4 has it under this name.
const EntryPlugin = webpack.EntryPlugin || webpack.SingleEntryPlugin;

// worker.ts is compiled in a child compiler, as plugins that compile entries of
// their own do, and by no other. It imports a type from types.ts, which so has
// no module, and whose error only the child compiler's ts-loader can report.
// The errors of the child compilation are put on the main one, which is the
// one the test harness looks at: once the build is done, or a ts-loader of the
// main compiler would take them for its own.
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
    entry: './app.js',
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

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': require('path').join(__dirname, "../../../index.js") } }
