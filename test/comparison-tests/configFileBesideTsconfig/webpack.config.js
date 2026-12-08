const webpack = require('webpack');
const { getTSInstanceFromCache } = require('../../dist/instance-cache');

// The build uses tsconfig.webpack.json. The tsconfig.json beside it, which an
// editor would use, includes app.ts too, along with tools/ that the build has
// nothing to do with. TypeScript should be asked to load only the project the
// build uses: a second one costs memory, and time to load on every build.
//
// typescript-projects.txt lists the projects TypeScript had loaded when the
// build was over.
class ListTypeScriptProjects {
    apply(compiler) {
        compiler.hooks.thisCompilation.tap('ListTypeScriptProjects', compilation => {
            compilation.hooks.processAssets.tap(
                { name: 'ListTypeScriptProjects', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE },
                () => {
                    const { snapshot } = getTSInstanceFromCache(compiler, 'config-file').typeScriptApiInstance;
                    const projects = snapshot.getProjects()
                        .map(project => require('path').basename(project.configFileName || 'a project with no config file'))
                        .sort();
                    compilation.emitAsset('typescript-projects.txt', new webpack.sources.RawSource(projects.join('\n')));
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
            { test: /\.ts$/, loader: 'ts-loader', options: { instance: 'config-file', configFile: 'tsconfig.webpack.json' } }
        ]
    },
    plugins: [new ListTypeScriptProjects()]
}
