// schema.graphql is turned into TypeScript by another loader and compiled
// by ts-loader, which gives it to TypeScript under a name it makes up. The
// name it would make up, schema.graphql.ts, is that of a real file, whose
// types app.ts imports. app.ts has to be checked against the real file, and
// what was made of schema.graphql has to be checked too: it has a type error.
// - patch0: schema.graphql is deleted, and other.js stops requiring it. Its
//   error goes.
// - patch1: app.ts changes, and is still checked against the real file.
module.exports = {
    mode: 'development',
    entry: ['./app.ts', './other.js'],
    output: {
        filename: 'bundle.js'
    },
    resolve: {
        extensions: ['.ts', '.js']
    },
    module: {
        rules: [
            { test: /\.ts$|\.graphql$/, loader: 'ts-loader' },
            { test: /\.graphql$/, enforce: 'pre', loader: './graphql-loader.js' }
        ]
    }
}
