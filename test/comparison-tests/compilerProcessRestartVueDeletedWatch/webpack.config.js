const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// Stands in for a compiler process that died between building the modules and
// the end-of-build recheck: once closed, every call to the TypeScript API throws.
//
// - patch0: component.vue, which app.ts imports, is deleted. app.ts is
//   compiled while TypeScript still has what ts-loader gave it for the
//   component, so it is the recheck that would find the import broken - and
//   the process dies before it.
// - patch1: other.ts changes. The new process has nothing of the component,
//   and app.ts, which the old one compiled, has to be checked again by it.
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

const options = { instance: 'restart', appendTsSuffixTo: [/\.vue$/] };

module.exports = {
    mode: 'development',
    entry: ['./app.ts', './other.ts'],
    output: {
        filename: 'bundle.js'
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader', options },
            { test: /\.vue$/, resourceQuery: /vue/, loader: 'ts-loader', options },
            { test: /\.vue$/, resourceQuery: /vue/, enforce: 'pre', loader: './block-loader.js' },
            { test: /\.vue$/, resourceQuery: { not: [/vue/] }, loader: './facade-loader.js' }
        ],
    },
    plugins: [new CloseTypeScriptApiBeforeSecondRecheck()]
}
