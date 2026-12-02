const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// Stands in for a compiler process that died between building the modules and
// the end-of-build recheck: once closed, every call to the TypeScript API throws.
//
// - patch0: a.ts and dep.ts change. far.ts gets dep's type through mid.ts,
//   so only the recheck finds that it no longer compiles - and the process
//   dies before it. The files this build compiled, a.ts first, stay owed.
//   (main.js requires a.ts, so that nothing ts-loader compiles depends on it.)
// - patch1: a.ts is deleted, and app.ts changes. The recheck must
//   not open the project with a.ts, and reports the error far.ts is owed.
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
    // One module at a time, so that a.ts is the first file compiled.
    parallelism: 1,
    entry: './main.js',
    output: {
        filename: 'bundle.js'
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
