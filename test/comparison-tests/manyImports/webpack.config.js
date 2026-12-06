const fs = require('fs');
const path = require('path');

// A project with more imports than Node.js can pass as arguments to a
// function: 600 files that each import 480 of the others, which is over twice
// the 125,000 or so that Node.js 22 takes. webpack bundles none of them, so
// the imports of all of them are resolved together, when the build is checked
// at its end. They are generated, as they'd be 5MB to keep.
const fileCount = 600;
const importsPerFile = 480;
const generatedPath = path.join(__dirname, 'generated');
fs.mkdirSync(generatedPath, { recursive: true });
for (let file = 0; file < fileCount; file++) {
    let text = '';
    for (let offset = 1; offset <= importsPerFile; offset++) {
        text += `import './file${(file + offset) % fileCount}';\n`;
    }
    fs.writeFileSync(
        path.join(generatedPath, `file${file}.ts`),
        `${text}export const value${file} = ${file};\n`
    );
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
    }
}
