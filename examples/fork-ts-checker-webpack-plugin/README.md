# TypeScript 7 + ts-loader + fork-ts-checker-webpack-plugin

A webpack 5 setup where `ts-loader` v10 only transpiles, and [fork-ts-checker-webpack-plugin](https://github.com/TypeStrong/fork-ts-checker-webpack-plugin) v10 type checks in a separate process. Both use TypeScript 7 (the native, `tsgo`-powered compiler).

```shell
npm install

# Start the dev server (http://localhost:8080)
npm start

# Production build to ./dist
npm run build
```

Notes:

- `ts-loader` v10 needs TypeScript 7.1.2 or later and Node.js 22.12 or later.
- TypeScript 7 needs `fork-ts-checker-webpack-plugin` v10, which is currently an alpha. Once it has a stable release, swap the pinned version for `"fork-ts-checker-webpack-plugin": "^10.0.0"`.
- `webpack.config.js` differs from [examples/simple](../simple/) in one way: `ForkTsCheckerWebpackPlugin` is in `plugins`. `ts-loader` detects the plugin and sets `transpileOnly: true` for you, so the commented-out `options` line is only there to illustrate that and can be deleted.
- Type errors are reported by the plugin. A production build fails on them. The dev server shows them after the bundle is ready, so a rebuild doesn't wait for the type check.
- To see it work, change `name: 'TypeScript 7'` to `name: 7` in `src/index.ts`.
