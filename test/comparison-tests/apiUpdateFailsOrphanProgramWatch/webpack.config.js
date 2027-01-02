const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// Stands in for a TypeScript API that fails one update while its process
// stays alive: the first update that gives the program of the files outside
// the project its new configuration throws.
// - patch0: tsconfig.json gets `noImplicitAny`, and notInProject.ts changes
//   so that webpack builds it. The update that was to give the option to its
//   program fails, and with it the build of the file.
// - patch1: app.ts changes. The program has to have the option by now:
//   notInProject.ts has an error.
class FailFirstReconfiguringUpdate {
    apply(compiler) {
        let failed = false;
        compiler.hooks.compilation.tap('FailFirstReconfiguringUpdate', () => {
            const snapshot = getTSInstanceFromCache(compiler, 'update')?.snapshot;
            if (failed || snapshot === undefined) {
                return;
            }
            const snapshotPrototype = Object.getPrototypeOf(snapshot);
            const update = Object.getOwnPropertyDescriptor(snapshotPrototype, 'update');
            Object.defineProperty(snapshotPrototype, 'update', {
                configurable: true,
                value(params) {
                    if (params.reconfigurePrograms === undefined) {
                        return update.get.call(this)(params);
                    }
                    failed = true;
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
    entry: { app: './app.ts', notInProject: './notInProject.ts' },
    output: {
        filename: '[name].js'
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader', options: { instance: 'update' } }
        ]
    },
    plugins: [new FailFirstReconfiguringUpdate()]
}
