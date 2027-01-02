const webpack = require('webpack');

// worker.ts is compiled in a child compiler, a new one in every build, as
// plugins that compile entries of their own do, and by no other. It imports a
// type from types.ts, which so has no module, and which has an error.
//
// The patch saves app.js alone. webpack then takes the module of worker.ts
// from its cache, and ts-loader doesn't run in the child compiler at all: the
// error in types.ts has to be reported all the same. The second patch fixes it.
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
    entry: './app.js',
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
