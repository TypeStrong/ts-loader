const webpack = require('webpack');
const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// A plugin that compiles worker.ts in a child compiler, a new one in every
// build, as plugins that compile entries of their own do. ts-loader starts a
// TypeScript process for each compiler, and webpack only says when the main one
// is closed: a child compiler's process has to end with its compilation, or a
// watch leaves one more running after every build.
//
// worker-typescript-process.txt says whether the child compiler's process was
// still running when its compilation was over.
class CompileWorkerInChildCompiler {
    apply(compiler) {
        compiler.hooks.make.tapAsync('CompileWorkerInChildCompiler', (compilation, callback) => {
            const childCompiler = compilation.createChildCompiler(
                'worker',
                { filename: 'worker.js' },
                [new webpack.EntryPlugin(compiler.context, './worker.ts', { name: 'worker' })]
            );
            childCompiler.runAsChild(err => {
                if (err) {
                    callback(err);
                    return;
                }
                const instance = getTSInstanceFromCache(childCompiler, 'child-compiler');
                compilation.emitAsset(
                    'worker-typescript-process.txt',
                    new webpack.sources.RawSource(isRunning(instance.typeScriptApiInstance.api) ? 'still running' : 'closed')
                );
                callback();
            });
        });
    }
}

// Every call throws once the process has gone.
function isRunning(api) {
    try {
        api.transpileModule('', {});
        return true;
    } catch {
        return false;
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
            { test: /\.ts$/, loader: 'ts-loader', options: { instance: 'child-compiler' } }
        ]
    },
    plugins: [new CompileWorkerInChildCompiler()]
}
