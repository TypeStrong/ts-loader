const VirtualFilesPlugin = require('./virtual-files-plugin');

// As declaredImportErrorWatch, for a file that keeps its own name: generated.ts
// only exists in webpack's input file system, so TypeScript has it from
// ts-loader alone, once it is compiled. generated.d.ts, which is on disk,
// answers the import of it when app.ts is compiled, before generated.ts is,
// and app.ts reads a property that only the declaration has. It also has an
// error that has nothing to do with the import.
// - The first build reports that error and nothing about the import.
// - patch0: other.ts changes. The same: app.ts is not checked again for
//   having an error, which would answer its import with generated.ts.
module.exports = {
    mode: 'development',
    // One module at a time, so that the errors come in the same order each run.
    parallelism: 1,
    entry: ['./app.ts', './other.ts'],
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
    plugins: [
        new VirtualFilesPlugin({
            'generated.ts': "export default { text: 'x' };\n"
        })
    ]
}
