const webpack = require('webpack');

// helper.ts has an error. At first no module is made from it, and the main
// compiler's ts-loader reports it, as a project file that it doesn't bundle.
// The patch has worker.ts import it, which a child compiler builds: the child
// compiler's ts-loader reports it from then on, and the main compiler's has
// to leave the error out, or it would be listed twice. The child compiler is
// made from another child compiler, which builds outer.js: the main
// compiler's ts-loader has to look that far.
class CompileInChildCompiler {
    constructor(name, entry, plugins = []) {
        this.name = name;
        this.entry = entry;
        this.plugins = plugins;
    }

    apply(compiler) {
        compiler.hooks.make.tapAsync('CompileInChildCompiler', (compilation, callback) => {
            compilation
                .createChildCompiler(this.name, { filename: `${this.name}.js` }, [
                    new webpack.EntryPlugin(compiler.context, this.entry, { name: this.name }),
                    ...this.plugins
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
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader' }
        ]
    },
    plugins: [
        new CompileInChildCompiler('outer', './outer.js', [
            new CompileInChildCompiler('worker', './worker.ts')
        ])
    ]
}
