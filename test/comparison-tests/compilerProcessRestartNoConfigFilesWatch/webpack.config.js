const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// Stands in for a compiler process that died between building the modules and
// the end-of-build recheck: once closed, every call to the TypeScript API throws.
//
// As compilerProcessRestartNothingCompiledWatch, in a project whose tsconfig
// lists no file that exists, so every file is compiled outside it. The
// rebuild after the process died (patch1) compiles nothing through ts-loader,
// and the new process has no file from the config to open the project with:
// top.ts still gets the error the build before couldn't report.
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
