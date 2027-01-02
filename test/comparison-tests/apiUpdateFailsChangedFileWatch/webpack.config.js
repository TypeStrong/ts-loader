const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// Stands in for a TypeScript API that fails one update while its process
// stays alive: the first update of the second build throws.
// - patch0: types.ts changes, which app.ts imports a type from and so
//   TypeScript reads from disk. The update that was to tell TypeScript of the
//   change fails, and with it the build of app.ts.
// - patch1: other.ts changes. TypeScript has to know the new text of types.ts
//   by now: app.ts has an error.
class FailFirstUpdateOfSecondBuild {
    apply(compiler) {
        let builds = 0;
        compiler.hooks.compilation.tap('FailFirstUpdateOfSecondBuild', () => {
            if (++builds !== 2) {
                return;
            }
            const snapshotPrototype = Object.getPrototypeOf(
                getTSInstanceFromCache(compiler, 'update').snapshot
            );
            const update = Object.getOwnPropertyDescriptor(snapshotPrototype, 'update');
            Object.defineProperty(snapshotPrototype, 'update', {
                configurable: true,
                value() {
                    Object.defineProperty(snapshotPrototype, 'update', update);
                    // Without its stack, which has ts-loader's line numbers.
                    throw Object.assign(new Error('The TypeScript API failed an update'), { stack: '' });
                }
            });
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
            { test: /\.ts$/, loader: 'ts-loader', options: { instance: 'update' } }
        ]
    },
    plugins: [new FailFirstUpdateOfSecondBuild()]
}
