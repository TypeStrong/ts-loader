const fs = require('fs');
const os = require('os');
const path = require('path');

// unbundled.ts is in the project and no module imports it, so only ts-loader's
// check at the end of the build looks at it. The test saves it with a type
// error, and so builds a copy of the project in a temporary folder.
//
// The compiler watches, and builds three times. Before the second, unbundled.ts
// gets its error, and the check at the end of that build fails, here in the
// errorFormatter. The third, which watching.invalidate() starts, compiles no
// file and is told of no change: it has to report the error all the same. It is
// the one the test harness looks at.
const project = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-loader-recheck-')));
process.on('exit', () => fs.rmSync(project, { recursive: true, force: true }));
for (const fileName of fs.readdirSync(path.join(__dirname, 'project'))) {
    fs.copyFileSync(path.join(__dirname, 'project', fileName), path.join(project, fileName));
}
const unbundled = path.join(project, 'unbundled.ts');
let failing = false;

class BuildThreeTimes {
    apply(compiler) {
        // With transpileOnly ts-loader doesn't watch it, and the second build would never start.
        compiler.hooks.compilation.tap('BuildThreeTimes', compilation => {
            compilation.fileDependencies.add(unbundled);
        });
        compiler.run = callback => {
            let builds = 0;
            const watching = compiler.watch({}, (err, stats) => {
                builds++;
                if (builds === 1) {
                    failing = true;
                    fs.writeFileSync(unbundled, "export const unbundled: number = 'one';\n");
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
