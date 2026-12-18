const webpack = require('webpack');

// webpack puts a hash of what a chunk is made from in the names it gives the
// output ([chunkhash]), and what ts-loader tells it about each file goes into
// that hash. So the hash must follow from the sources alone, not from what the
// process has compiled before: webpack's persistent cache keeps what a module
// was told, and a build that takes modules from it has to give the names that a
// build without it gives.
// - patch0: dep.ts is edited, and the hash is another.
// - patch1: the edit is undone. The sources are those of the first build, and
//   so is the hash.
//
// output-hash.txt says whether the hash is the first build's.
class CompareHashWithFirstBuild {
    apply(compiler) {
        let firstHash;
        compiler.hooks.thisCompilation.tap('CompareHashWithFirstBuild', compilation => {
            compilation.hooks.processAssets.tap(
                { name: 'CompareHashWithFirstBuild', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
                () => {
                    const [chunk] = compilation.chunks;
                    firstHash = firstHash || chunk.hash;
                    compilation.emitAsset(
                        'output-hash.txt',
                        new webpack.sources.RawSource(chunk.hash === firstHash ? "the first build's" : 'another')
                    );
                }
            );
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
    plugins: [new CompareHashWithFirstBuild()]
}
