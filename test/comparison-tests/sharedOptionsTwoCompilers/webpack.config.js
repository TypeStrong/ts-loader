const webpack = require('webpack');

// Stands in for fork-ts-checker-webpack-plugin, which ts-loader knows by name:
// a compiler that has it gets `transpileOnly` by default.
class ForkTsCheckerWebpackPlugin {
    apply() {}
}

// Before this compiler builds, another one builds the same file with the same
// rules, and so the same loader options object, and with the plugin. What
// ts-loader makes of the options for that compiler must not be what it uses
// for this one, which has no such plugin and so reports the error in app.ts.
//
// other-compiler-errors.txt has the number of errors the other compiler
// reported: none, as it only transpiles.
class BuildWithAnotherCompilerFirst {
    apply(compiler) {
        let otherCompilerErrors;
        compiler.hooks.beforeCompile.tapAsync('BuildWithAnotherCompilerFirst', (_params, callback) => {
            const otherCompiler = webpack({
                mode: 'development',
                context: compiler.context,
                entry: './app.ts',
                module: { rules: compiler.options.module.rules },
                resolve: { extensions: ['.ts', '.js'] },
                resolveLoader: { alias: compiler.options.resolveLoader.alias },
                plugins: [new ForkTsCheckerWebpackPlugin()]
            });
            otherCompiler.compile((err, compilation) => {
                otherCompilerErrors = err ? String(err) : String(compilation.errors.length);
                otherCompiler.close(() => callback());
            });
        });
        compiler.hooks.thisCompilation.tap('BuildWithAnotherCompilerFirst', compilation => {
            compilation.hooks.processAssets.tap('BuildWithAnotherCompilerFirst', () => {
                compilation.emitAsset(
                    'other-compiler-errors.txt',
                    new webpack.sources.RawSource(otherCompilerErrors)
                );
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
            { test: /\.ts$/, loader: 'ts-loader' }
        ]
    },
    plugins: [new BuildWithAnotherCompilerFirst()]
}
