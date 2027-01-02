const webpack = require('webpack');

// webpack 4 has it under this name.
const EntryPlugin = webpack.EntryPlugin || webpack.SingleEntryPlugin;

// worker.ts is compiled in a child compiler, and app.ts in the main one, with
// one tsconfig.json for both. To the child compiler's ts-loader, app.ts is a
// project file that no module of its compilation is made from. It is the main
// compiler's to report, and to emit the declaration file of: the error in it
// is reported once, and the child compilation has no declaration files. To the
// main compiler's ts-loader, worker.ts (requested with a query) and types.ts,
// which worker.ts imports a type from, are the same. The child compiler's
// ts-loader reports their type errors, so the main compiler's leaves those
// out: each is reported once. The error in worker.ts's declaration file is
// the main compiler's alone, as it emits that file. The error in
// tsconfig.json is each compilation's own, and is reported twice. The
// errors of the child compilation are put on the main one, which is the one
// the test harness looks at: once the build is done, or the main compiler's
// ts-loader would take them for its own.
class CompileWorkerInChildCompiler {
    apply(compiler) {
        let workerErrors = [];
        compiler.hooks.make.tapAsync('CompileWorkerInChildCompiler', (compilation, callback) => {
            compilation
                .createChildCompiler('worker', { filename: 'worker.js' }, [
                    new EntryPlugin(compiler.context, './worker.ts?inline', 'worker')
                ])
                .runAsChild((err, _entries, workerCompilation) => {
                    if (!err) {
                        workerErrors = [
                            ...workerCompilation.errors,
                            ...Object.keys(workerCompilation.assets)
                                .filter(isDeclarationFile)
                                .map(assetName => new Error(`The child compilation emitted ${assetName}`))
                        ];
                    }
                    callback(err);
                });
        });
        // The main compilation's declaration files are named relative to the
        // output folder. The harness builds into a temporary one, which on
        // Windows can be on another drive, where no such name can be written.
        compiler.hooks.emit.tap('CompileWorkerInChildCompiler', compilation => {
            for (const assetName of Object.keys(compilation.assets).filter(isDeclarationFile)) {
                delete compilation.assets[assetName];
            }
        });
        compiler.hooks.done.tap('CompileWorkerInChildCompiler', stats => {
            stats.compilation.errors.push(...workerErrors);
        });
    }
}

function isDeclarationFile(assetName) {
    return assetName.endsWith('.d.ts');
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
