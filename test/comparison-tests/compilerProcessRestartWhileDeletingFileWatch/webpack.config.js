const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// Stands in for a compiler process that died: once closed, every call to the
// TypeScript API throws, as it does when the process is gone.
//
// b.ts reaches ts-loader changed by another loader, so a restarted process
// would be told its contents again - but the second build deletes it, and the
// process is already dead when that build starts, so the removal is still
// waiting to be passed on. The new process must not be handed b.ts: app.ts
// gets its "cannot find module" error.
class CloseTypeScriptApiBeforeSecondBuild {
    apply(compiler) {
        let builds = 0;
        compiler.hooks.watchRun.tap('CloseTypeScriptApiBeforeSecondBuild', () => {
            if (++builds === 2) {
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
            { test: /\.ts$/, enforce: 'pre', loader: './make-b-a-string-loader.js' }
        ]
    },
    plugins: [new CloseTypeScriptApiBeforeSecondBuild()]
}
