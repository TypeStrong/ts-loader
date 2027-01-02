const path = require('path');
const webpack = require('webpack');

// Each patch is built by a new compiler, with webpack's persistent cache. A
// child compiler builds w.js, which requires worker.ts. helper.ts, which
// worker.ts imports, and types.ts, which it imports a type from, each have an
// error. The child compiler's ts-loader reports both, and the main
// compiler's, which has the three files in its project, leaves them out.
// - patch0: app.ts changes, so the main compiler's ts-loader runs, and the
//   child compilation comes from the cache. Each error is listed once still.
// - patch1, patch3: nothing changes, so every module comes from the cache and
//   ts-loader doesn't run. Each error is listed once, as in the build before.
// - patch2: w.js no longer requires worker.ts. No file of the project
//   changed, but the child compilation has lost both errors: the main
//   compiler's ts-loader has to run, and report them.
class CompileWorkerInChildCompiler {
    apply(compiler) {
        compiler.hooks.make.tapAsync('CompileWorkerInChildCompiler', (compilation, callback) => {
            compilation
                .createChildCompiler('worker', { filename: 'worker.js' }, [
                    new webpack.EntryPlugin(compiler.context, './w.js', { name: 'worker' })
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
    cache: {
        type: 'filesystem',
        cacheDirectory: path.join(__dirname, '.cache')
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
