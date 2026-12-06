// schema.graphql is a module of the build that ts-loader doesn't compile.
// schema.graphql.ts, beside it, is a real file whose types app.ts imports.
// It has the name ts-loader would make up for schema.graphql if it did
// compile it.
// - patch0: schema.graphql is deleted, and other.js stops requiring it.
//   TypeScript must not be told that schema.graphql.ts has gone.
// - patch1: app.ts changes, and is still checked against schema.graphql.ts.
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
            { test: /\.ts$/, loader: 'ts-loader' },
            { test: /\.graphql$/, loader: './graphql-loader.js' }
        ]
    }
}
