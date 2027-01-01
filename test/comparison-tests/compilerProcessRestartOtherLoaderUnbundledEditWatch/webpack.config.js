const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// Stands in for a compiler process that died: once closed, every call to the
// TypeScript API throws, as it does when the process is gone.
//
// Another loader changes b.ts before ts-loader, so TypeScript is given its
// text. patch0 takes b.ts out of the bundle: app.ts only imports a type from
// it. patch1 edits b.ts, with the process gone. The new process must not be
// given the text b.ts had, and so reports the error app.ts has with the edit.
// With `compilerOptions`, as the config is then read, and the process found
// dead, before ts-loader looks at the files that changed.
class CloseTypeScriptApiBeforeThirdBuild {
    apply(compiler) {
        let builds = 0;
        compiler.hooks.watchRun.tap('CloseTypeScriptApiBeforeThirdBuild', () => {
            if (++builds === 3) {
                getTSInstanceFromCache(compiler, 'restart').api.close();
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
            { test: /\.ts$/, loader: 'ts-loader', options: { instance: 'restart', compilerOptions: { removeComments: true } } },
            { test: /\.ts$/, enforce: 'pre', loader: './make-b-a-number-loader.js' }
        ]
    },
    plugins: [new CloseTypeScriptApiBeforeThirdBuild()]
}
