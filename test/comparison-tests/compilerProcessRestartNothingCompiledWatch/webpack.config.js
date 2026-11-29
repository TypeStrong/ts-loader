const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// Stands in for a compiler process that died between building the modules and
// the end-of-build recheck: once closed, every call to the TypeScript API throws.
//
// The rebuild after that (patch1) only changes other.js, so ts-loader compiles
// nothing in it. The recheck the build before couldn't finish still has to
// happen, in a process that has been told of no file yet: top.ts gets its error.
class CloseTypeScriptApiBeforeSecondRecheck {
    apply(compiler) {
        let builds = 0;
        compiler.hooks.compilation.tap('CloseTypeScriptApiBeforeSecondRecheck', compilation => {
            if (compilation.compiler.isChild()) {
                return;
            }
            const build = ++builds;
            compilation.hooks.finishModules.tap('CloseTypeScriptApiBeforeSecondRecheck', () => {
                if (build === 2) {
                    getTSInstanceFromCache(compiler, 'restart').typeScriptApiInstance.api.close();
                }
            });
        });
    }
}

module.exports = {
    mode: 'development',
    entry: { bundle: './app.ts', plain: './other.js' },
    output: {
        filename: '[name].js'
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader', options: { instance: 'restart' } }
        ]
    },
    plugins: [new CloseTypeScriptApiBeforeSecondRecheck()]
}
