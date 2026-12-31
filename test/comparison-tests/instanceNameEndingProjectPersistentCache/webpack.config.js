var path = require('path');

// Two instances, one named as the other with `-project` after it, and
// webpack's persistent cache. app.ts imports dep/dep.ts, so its instance is
// the first to report: the error in app.ts must not be taken for a copy that
// the other instance keeps of an error of a project file.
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
            { test: /\.ts$/, exclude: path.join(__dirname, 'dep'), loader: 'ts-loader', options: { instance: 'a-project' } },
            { test: /\.ts$/, include: path.join(__dirname, 'dep'), loader: 'ts-loader', options: { instance: 'a' } }
        ]
    }
}
