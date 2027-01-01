const webpack = require('webpack');

// webpack 4 has it under this name.
const EntryPlugin = webpack.EntryPlugin || webpack.SingleEntryPlugin;

// worker.ts is compiled in a child compiler, and app.ts in the main one, with
// one tsconfig.json for both. To the child compiler's ts-loader, app.ts is a
// project file that no module of its compilation is made from. It is the main
// compiler's to report, and to emit the declaration file of: the error in it
// is reported once, and the child compilation has no declaration files. The
// errors of the child compilation are put on the main one, which is the one
// the test harness looks at: once the build is done, or the main compiler's
// ts-loader would take them for its own.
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
                        workerErrors = [
                            ...workerCompilation.errors,
                            ...Object.keys(workerCompilation.assets)
                                .filter(assetName => assetName.endsWith('.d.ts'))
                                .map(assetName => new Error(`The child compilation emitted ${assetName}`))
                        ];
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
            { test: /\.ts$/, loader: 'ts-loader' }
        ]
    },
    plugins: [new CompileWorkerInChildCompiler()]
}

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': require('path').join(__dirname, "../../../index.js") } }
