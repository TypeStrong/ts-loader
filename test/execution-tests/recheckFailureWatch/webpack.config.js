const fs = require('fs');
const os = require('os');
const path = require('path');

// entry.ts imports a type from t.ts through t2.ts, and only types, so webpack
// has no module for either and builds nothing when t.ts changes: only
// ts-loader's check at the end of the build finds the error that the change
// makes in entry.ts. The test saves t.ts, and so builds a copy of the project
// in a temporary folder.
//
// The compiler watches, and builds three times. Before the second, t.ts gets
// another type, and the check at the end of that build fails, here in the
// errorFormatter. The third, which watching.invalidate() starts, compiles no
// file and is told of no change: it has to report the error all the same. It is
// the one the test harness looks at.
const project = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-loader-recheck-')));
process.on('exit', () => {
    try {
        fs.rmSync(project, { recursive: true, force: true });
    } catch {
        // best effort: it is in the temporary folder
    }
});
for (const fileName of fs.readdirSync(path.join(__dirname, 'project'))) {
    fs.copyFileSync(path.join(__dirname, 'project', fileName), path.join(project, fileName));
}
const changedFile = path.join(project, 't.ts');
let failing = false;

class BuildThreeTimes {
    apply(compiler) {
        // With transpileOnly ts-loader doesn't watch it, and the second build would never start.
        compiler.hooks.compilation.tap('BuildThreeTimes', compilation => {
            compilation.fileDependencies.add(changedFile);
        });
        compiler.run = callback => {
            let builds = 0;
            const watching = compiler.watch({}, (err, stats) => {
                builds++;
                if (builds === 1) {
                    failing = true;
                    fs.writeFileSync(changedFile, 'export type T = string;\n');
                } else if (builds === 2) {
                    watching.invalidate();
                } else {
                    watching.close(() => callback(err, stats));
                }
            });
        };
    }
}

module.exports = {
    mode: 'development',
    context: project,
    entry: './entry.ts',
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            {
                test: /\.ts$/,
                loader: 'ts-loader',
                options: {
                    errorFormatter(error) {
                        if (failing) {
                            failing = false;
                            throw new Error('The errorFormatter failed');
                        }
                        return `TS${error.code}: ${error.content}`;
                    }
                }
            }
        ]
    },
    plugins: [new BuildThreeTimes()]
};

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': require('path').join(__dirname, "../../../index.js") } }
