const webpack = require('webpack');

// worker.ts is compiled in a child compiler, and a loader of one of its
// imports makes a compiler of its own from that one. webpack gives a compiler
// the hooks of the one it is made from, ts-loader's among them: the inner
// compiler's end must not close the TypeScript process of the child compiler,
// which has late.ts still to compile. Closed, it was restarted with a warning.
//
// worker-compilation.txt has the warnings and errors of the child compiler's
// compilation.
class CompileWorkerInChildCompiler {
    apply(compiler) {
        compiler.hooks.make.tapAsync('CompileWorkerInChildCompiler', (compilation, callback) => {
            compilation
                .createChildCompiler('worker', { filename: 'worker.js' }, [
                    new webpack.EntryPlugin(compiler.context, './worker.ts', { name: 'worker' })
                ])
                .runAsChild((err, _entries, childCompilation) => {
                    if (err) {
                        callback(err);
                        return;
                    }
                    const messages = [...childCompilation.warnings, ...childCompilation.errors].map(
                        ({ message }) => message
                    );
                    compilation.emitAsset(
                        'worker-compilation.txt',
                        new webpack.sources.RawSource(messages.join('\n') || 'no warnings or errors')
                    );
                    callback();
                });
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
            { test: /\.ts$/, loader: 'ts-loader' },
            { test: /\.txt$/, loader: './spawn.loader.js' }
        ]
    },
    plugins: [new CompileWorkerInChildCompiler()]
}
