// webpack lets a compiler build again after its watch has been closed. ts-loader
// ends its TypeScript process when the watch closes, so it has to start another
// for the next build - and not take the first one's end for a crash, which it
// reports as "The TypeScript compiler process stopped unexpectedly".
//
// Stands in for watching.close() followed by compiler.watch(): the hook webpack
// calls when a watch closes is called before the second build. That build finds
// the type error dep.ts now causes in app.ts, and reports nothing else.
class CloseWatchBeforeSecondBuild {
    apply(compiler) {
        let builds = 0;
        compiler.hooks.watchRun.tap('CloseWatchBeforeSecondBuild', () => {
            if (++builds === 2) {
                compiler.hooks.watchClose.call();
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
            { test: /\.ts$/, loader: 'ts-loader' }
        ]
    },
    plugins: [new CloseWatchBeforeSecondBuild()]
}
