var fs = require('fs');
var path = require('path');

// Each patch is built by a new compiler, and neither changes a source file.
// other.ts (nothing imports it) is saved with an error while the first build
// runs, after TypeScript has read it, so that build reports nothing.
// - patch0: webpack has to see that other.ts may have changed since the first
//   build began, and build app.ts, which keeps its errors, again.
// - patch1: every module comes from the cache, with the error.
var saved = false;
class SaveOtherDuringFirstBuild {
    apply(compiler) {
        compiler.hooks.compilation.tap('SaveOtherDuringFirstBuild', compilation => {
            compilation.hooks.finishModules.tap('SaveOtherDuringFirstBuild', () => {
                if (!saved) {
                    saved = true;
                    fs.writeFileSync(path.join(__dirname, 'other.ts'), "export const other: number = 'two';\n");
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
    cache: {
        type: 'filesystem',
        cacheDirectory: path.join(__dirname, '.cache')
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$/, loader: 'ts-loader' }
        ]
    },
    plugins: [new SaveOtherDuringFirstBuild()]
}
