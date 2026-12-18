var path = require('path');

// The errorFormatter prints no position, so an error that moves keeps its
// message. app.ts has two declarations whose types come from types.ts, which
// it imports through util.ts: when types.ts changes webpack doesn't build
// app.ts again, and ts-loader checks it at the end of the build. Each patch
// is built by a new compiler.
// - patch0: types.ts changes and the error stays where it is. This build has
//   webpack store app.ts apart from the modules it builds from now on.
// - patch1: types.ts fixes the error on line 3 and makes the same one on
//   line 5. The module of app.ts has to be stored again for that.
// - patch2: other.js changes, which ts-loader has nothing to do with, so it
//   doesn't run at all. The error is still reported on line 5.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './other.js'],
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
            {
                test: /\.ts$/,
                loader: 'ts-loader',
                options: {
                    errorFormatter: function (error) {
                        return 'TS' + error.code + ': ' + error.content;
                    }
                }
            }
        ]
    }
}
