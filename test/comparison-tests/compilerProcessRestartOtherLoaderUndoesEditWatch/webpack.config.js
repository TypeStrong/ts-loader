const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// Stands in for a compiler process that died: once closed, every call to the
// TypeScript API throws, as it does when the process is gone.
//
// b.ts first reaches ts-loader as it is on disk. The second build compiles it
// again after an edit that another loader undoes, so ts-loader is handed the
// same text as before while the file on disk now differs. The third build
// doesn't compile it: the restarted process has to be told its contents, or
// it reads b.ts from disk and app.ts gets an error.
class CloseTypeScriptApiBeforeThirdBuild {
    apply(compiler) {
        let builds = 0;
        compiler.hooks.watchRun.tap('CloseTypeScriptApiBeforeThirdBuild', () => {
            if (++builds === 3) {
                getTSInstanceFromCache(compiler, 'restart').typeScriptApiInstance.api.close();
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
            { test: /\.ts$/, loader: 'ts-loader', options: { instance: 'restart' } },
            { test: /\.ts$/, enforce: 'pre', loader: './undo-the-edit-loader.js' }
        ]
    },
    plugins: [new CloseTypeScriptApiBeforeThirdBuild()]
}
