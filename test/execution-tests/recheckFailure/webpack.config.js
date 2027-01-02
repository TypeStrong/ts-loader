const path = require('path');
const state = require('./state');

// c.ts imports b.ts through a.ts, so when b.ts changes webpack builds neither
// a.ts nor c.ts again, and only ts-loader's check at the end of the build finds
// the error that the change makes in c.ts.
//
// The compiler is run three times, as a program that calls compiler.run() again
// does. In the second, b.ts has changed and the check at the end of the build
// fails, here in the errorFormatter. The third has to report the error in c.ts
// that the second didn't get to: it is the one the test harness looks at.
class RunThreeTimes {
    apply(compiler) {
        const run = compiler.run.bind(compiler);
        compiler.run = callback => {
            run(() => {
                state.changed = true;
                state.failing = true;
                run(() => run(callback));
            });
        };
    }
}

module.exports = {
    mode: 'development',
    entry: './c.ts',
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            {
                test: /\.ts$/,
                use: [
                    {
                        loader: 'ts-loader',
                        options: {
                            errorFormatter(error) {
                                if (state.failing) {
                                    state.failing = false;
                                    throw new Error('The errorFormatter failed');
                                }
                                return `TS${error.code}: ${error.content}`;
                            }
                        }
                    },
                    { loader: path.join(__dirname, 'changeB.loader.js') }
                ]
            }
        ]
    },
    plugins: [new RunThreeTimes()]
};

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = { alias: { 'ts-loader': require('path').join(__dirname, "../../../index.js") } }
