var path = require('path');

// extra.ts is an entry that tsconfig.json doesn't include. In production mode
// webpack joins it with mid.ts and dep.ts into one concatenated module, with
// extra.ts as its root, and lists that module in place of the root. Each
// patch is built by a new compiler.
// - patch0: dep.ts changes the type of the value that extra.ts assigns to
//   `extra`. webpack takes the module of extra.ts from its persistent cache,
//   and ts-loader has to find it inside the concatenated module to make
//   extra.ts a root of the synthetic program again. Its new error is reported.
// - patch1: other.js changes, which ts-loader has nothing to do with. The
//   error of patch0 is still reported.
module.exports = {
    mode: 'production',
    entry: ['./app.ts', './extra.ts', './other.js'],
    output: {
        filename: 'bundle.js'
    },
    optimization: {
        // The test compares bundle.js after every build, so it has to be
        // written when there is an error too, and in a form that can be read.
        emitOnErrors: true,
        minimize: false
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
    }
}
