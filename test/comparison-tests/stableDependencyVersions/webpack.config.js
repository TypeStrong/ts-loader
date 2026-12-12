const webpack = require('webpack');

// For each file it compiles, ts-loader tells webpack the versions of the files
// its types depend on, and webpack hashes them into the names it gives the
// output ([chunkhash], [fullhash]). So they must be the same whenever the
// sources are: wherever the project is checked out (no absolute paths), and
// whether or not this process has compiled the dependency yet (dep.ts, which
// app.ts is compiled before, is described as types.d.ts is: by its text).
//
// dependency-versions.txt lists what each module was given.
class ListDependencyVersions {
    apply(compiler) {
        compiler.hooks.thisCompilation.tap('ListDependencyVersions', compilation => {
            compilation.hooks.processAssets.tap(
                { name: 'ListDependencyVersions', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
                () => {
                    const lines = [...compilation.modules]
                        .filter(module => module.buildMeta && module.buildMeta.tsLoaderDefinitionFileVersions)
                        .map(module => `${module.readableIdentifier(compilation.requestShortener)}: ${module.buildMeta.tsLoaderDefinitionFileVersions.join(', ')}`)
                        .sort();
                    compilation.emitAsset('dependency-versions.txt', new webpack.sources.RawSource(lines.join('\n')));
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
    plugins: [new ListDependencyVersions()]
}
