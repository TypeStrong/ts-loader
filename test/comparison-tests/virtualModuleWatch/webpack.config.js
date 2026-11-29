const { getTSInstanceFromCache } = require('../../dist/instance-cache');
const VirtualFilesPlugin = require('./virtual-files-plugin');

// generated.ts only exists in webpack's input file system, so TypeScript
// learns of it when ts-loader compiles it - after app.ts, which imports it.
// - first build: app.ts's import must resolve all the same. So must
//   setup.ts's import of effects.ts, also virtual, for its side effects:
//   that one fails with another error (TS2882).
// - patch0: webpack's watcher reports generated.ts as removed; it isn't.
// - patch1: the compiler process has died (see below). The new one has to be
//   told generated.ts again, though webpack doesn't rebuild it: app.ts's error
//   is about its type, not that it can't be found.
//
// Stands in for a compiler process that died: once closed, every call to the
// TypeScript API throws, as it does when the process is gone.
class CloseTypeScriptApiBeforeThirdBuild {
    apply(compiler) {
        let builds = 0;
        compiler.hooks.watchRun.tap('CloseTypeScriptApiBeforeThirdBuild', () => {
            if (++builds === 3) {
                getTSInstanceFromCache(compiler, 'virtual').typeScriptApiInstance.api.close();
            }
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
            { test: /\.ts$/, loader: 'ts-loader', options: { instance: 'virtual' } }
        ]
    },
    plugins: [
        new VirtualFilesPlugin({
            'generated.ts': 'export const generated: number = 1;\n',
            'effects.ts': 'console.log("effects");\n'
        }),
        new CloseTypeScriptApiBeforeThirdBuild()
    ]
}
