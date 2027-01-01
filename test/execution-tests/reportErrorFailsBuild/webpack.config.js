const path = require('path');
const { getTSInstanceFromCache } = require('../../../dist/instance-cache');

// Stands in for anything that throws while ts-loader reports at the end of a
// build. The error has to fail the build: thrown from the hook, webpack 4
// doesn't catch it.
class ThrowInEndOfBuildReport {
    apply(compiler) {
        compiler.hooks.compilation.tap('ThrowInEndOfBuildReport', compilation => {
            compilation.hooks.finishModules.tap('ThrowInEndOfBuildReport', () => {
                Object.defineProperty(getTSInstanceFromCache(compiler, 'report'), 'changedFilesThisBuild', {
                    get() {
                        throw new Error("an error in ts-loader's end-of-build report");
                    }
                });
            });
        });
    }
}

module.exports = {
    mode: 'development',
    entry: './app.ts',
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader', options: { instance: 'report' } }
        ]
    },
    plugins: [new ThrowInEndOfBuildReport()]
}

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': path.join(__dirname, "../../../index.js") } }
