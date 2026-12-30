const webpack = require('webpack');

// ts-loader knows fork-ts-checker-webpack-plugin by name, and only transpiles
// by default in a compiler that has it.
class ForkTsCheckerWebpackPlugin {
    apply() {}
}

// Another compiler, with the plugin, first builds the same file with the same
// loader options object. This one must still report the error in app.ts.
// other-compiler-errors.txt has the other's number of errors: none.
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
