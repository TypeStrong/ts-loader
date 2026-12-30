# `ts-loader` - TypeScript loader for webpack

[![npm version](https://img.shields.io/npm/v/ts-loader.svg)](https://www.npmjs.com/package/ts-loader)
[![ci](https://github.com/TypeStrong/ts-loader/actions/workflows/ci.yml/badge.svg)](https://github.com/TypeStrong/ts-loader/actions/workflows/ci.yml)
[![Downloads](https://img.shields.io/npm/dm/ts-loader.svg)](https://npmjs.org/package/ts-loader)
[![node version](https://img.shields.io/node/v/ts-loader.svg)](https://www.npmjs.com/package/ts-loader)
[![code style: prettier](https://img.shields.io/badge/code_style-prettier-ff69b4.svg)](https://github.com/prettier/prettier)

`ts-loader` lets webpack compile your TypeScript files. It type checks your code and reports TypeScript errors as part of your webpack build.

This README covers **v10**, which uses TypeScript 7's native compiler API. If you are on TypeScript 6 or earlier, use v9 (`npm install ts-loader@9 --save-dev`) and see the [v9 README](https://github.com/TypeStrong/ts-loader/tree/v9.6.2#readme).

## Getting started

### 1. Install

```
npm install --save-dev ts-loader typescript webpack webpack-cli html-webpack-plugin
```

or

```
pnpm add --save-dev ts-loader typescript webpack webpack-cli html-webpack-plugin
```

`ts-loader` v10 needs TypeScript 7.1 or later.

### 2. Configure webpack

Create a `webpack.config.js`:

```javascript
const HtmlWebpackPlugin = require('html-webpack-plugin');

/** @type {import('webpack').Configuration} */
module.exports = {
  mode: 'development',
  entry: './src/index.ts',
  module: {
    rules: [{ test: /\.tsx?$/, loader: 'ts-loader' }],
  },
  resolve: {
    // Let imports without an extension find .ts and .tsx files
    extensions: ['.ts', '.tsx', '.js'],
  },
  plugins: [new HtmlWebpackPlugin()],
};
```

If your `package.json` has `"type": "module"`, name this file `webpack.config.cjs`, or write it as an ES module as [examples/simple](examples/simple/webpack.config.js) does. If you use `.mts` or `.cts` files, or write imports with a `.js` extension, see [ESM-style imports](#esm-style-imports).

### 3. Add a `tsconfig.json`

```json
{
  "compilerOptions": {
    "strict": true
  }
}
```

[`tsconfig.json`](https://www.typescriptlang.org/docs/handbook/tsconfig-json.html) holds your TypeScript options, so your editor, the `tsc` command and `ts-loader` all use the same settings.

### 4. Run webpack

Put your code in `src/index.ts`, then run:

```
npx webpack
```

(or `pnpm webpack`). This writes the bundle to `dist/main.js` and creates `dist/index.html`, which loads it. Open `dist/index.html` in a browser to run your code. If your code has a TypeScript error, webpack reports it and the build fails.

Add `--watch` to rebuild when files change. `ts-loader` also works with [webpack-dev-server](https://webpack.js.org/configuration/dev-server/) and webpack's [Node.js API](https://webpack.js.org/api/node/).

For a complete working setup, see [examples/simple](examples/simple/).

## Compatibility

- TypeScript: 7.1+
- webpack: 4.x and 5.x
- Node.js: 22.12+

The test suite runs on every pull request on Linux, macOS and Windows. The execution tests run against TypeScript 7.1 and TypeScript@next, on Node.js 22, 24 and 26 (24 and 26 on macOS), with webpack 4 and 5; the comparison tests run on Node.js 26 with webpack 5. If you find a problem the tests don't catch, please [open an issue](https://github.com/TypeStrong/ts-loader/issues), or better yet, send a PR with a test.

## Guides

### Faster builds

Type checking takes longer as your project grows, because TypeScript checks every file on each rebuild. Setting the [`transpileOnly`](#transpileonly) option to `true` skips type checking, which makes builds much faster, but you lose type errors (and declaration files, unless you use [`isolatedDeclarations`](#declaration-files-dts)).

To get both speed and type checking, use `transpileOnly: true` together with [fork-ts-checker-webpack-plugin](https://github.com/TypeStrong/fork-ts-checker-webpack-plugin), which type checks in a separate process.

> **Note:** TypeScript 7 needs fork-ts-checker-webpack-plugin v10, which is currently an alpha (`npm install -D fork-ts-checker-webpack-plugin@alpha`). For a complete working setup, see [examples/fork-ts-checker-webpack-plugin](examples/fork-ts-checker-webpack-plugin/).

### Sourcemaps

To debug your original TypeScript in the browser:

1. Set `"sourceMap": true` in your `tsconfig.json`.
2. Set webpack's [`devtool`](https://webpack.js.org/configuration/devtool/) option. Some good choices:
   - `'inline-source-map'` - a good all-rounder; works well with karma-webpack.
   - `'eval-cheap-module-source-map'` - fast rebuilds while developing.
   - `'source-map'` - separate sourcemap files, typically for production.

### Using with Babel

`ts-loader` works well with [babel-loader](https://github.com/babel/babel-loader). Chain them so that `ts-loader` runs first: `use: ['babel-loader', 'ts-loader']` (webpack applies loaders from right to left).

### ESM-style imports

If you write imports the way Node.js ESM needs them, with a `.js` extension (`import { foo } from './foo.js'` for a file called `foo.ts`), tell webpack to look for the TypeScript file too. If you use `.mts` or `.cts` files, also widen the rule's `test` so they reach `ts-loader`:

```javascript
module.exports = {
  // ...
  module: {
    rules: [{ test: /\.([cm]?ts|tsx)$/, loader: 'ts-loader' }],
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.js'],
    extensionAlias: {
      '.js': ['.js', '.ts', '.tsx'],
      '.cjs': ['.cjs', '.cts'],
      '.mjs': ['.mjs', '.mts'],
    },
  },
};
```

### `paths` module resolution

TypeScript's [`paths`](https://www.typescriptlang.org/tsconfig/#paths) option lets you import modules through aliases such as `@app/utils`. TypeScript doesn't rewrite these imports in its output, so webpack also needs to know how to resolve them.

TypeScript 7 removed the `baseUrl` option, so each `paths` entry must be relative to the `tsconfig.json` it is declared in:

```json
{
  "compilerOptions": {
    "paths": {
      "@app/*": ["./src/app/*"],
      "@lib/*": ["./src/lib/*"]
    }
  }
}
```

With webpack 5.105 or later, webpack can read `paths` from your `tsconfig.json` using [`resolve.tsconfig`](https://webpack.js.org/configuration/resolve/#resolvetsconfig):

```javascript
module.exports = {
  // ...
  resolve: {
    tsconfig: true, // or a path, e.g. './path/to/tsconfig.json'
  },
};
```

With webpack 4 or older versions of webpack 5, use [tsconfig-paths-webpack-plugin](https://www.npmjs.com/package/tsconfig-paths-webpack-plugin) v4 or later:

```javascript
const TsconfigPathsPlugin = require('tsconfig-paths-webpack-plugin');

module.exports = {
  // ...
  resolve: {
    plugins: [
      new TsconfigPathsPlugin({ configFile: './path/to/tsconfig.json' }),
    ],
  },
};
```

### Declaration files (.d.ts)

To output declaration files, set `"declaration": true` in your `tsconfig.json`.

- With `transpileOnly: false` (the default), they are emitted from the type-checked program.
- With `transpileOnly: true`, they are only emitted if you also set [`"isolatedDeclarations": true`](https://www.typescriptlang.org/tsconfig/#isolatedDeclarations). If you use fork-ts-checker-webpack-plugin, you can [configure it](https://github.com/TypeStrong/fork-ts-checker-webpack-plugin#typescript-options) to output declaration files instead.

They are written where `tsc` writes them: into `declarationDir` (or `outDir`) if your config sets one, and beside their source files if not. One case differs: with `transpileOnly` and the [`context`](#context) option, they are written beside their source files unless your config also sets `rootDir`.

When type checking, errors that TypeScript only finds while writing them, such as `TS4094`, are reported with the file's other errors.

To bundle them into a single .d.ts file, you can use [DeclarationBundlerPlugin](https://www.npmjs.com/package/types-webpack-bundler).

### Code splitting and importing other files

Dynamic `import()` calls work as webpack [split points](https://webpack.js.org/guides/code-splitting/#dynamic-imports), so you can code split without any extra setup.

To import non-TypeScript files such as CSS, TypeScript needs a declaration for them. For example, add this to a `.d.ts` file in your project:

```typescript
declare module '*.css';
```

### Watch mode

If TypeScript writes `.js` or `.d.ts` files into folders webpack is watching, webpack can rebuild in an endless loop. Tell webpack to ignore them:

```javascript
// webpack 5
plugins: [
  new webpack.WatchIgnorePlugin({ paths: [/\.js$/, /\.d\.[cm]?ts$/] }),
],

// webpack 4
plugins: [
  new webpack.WatchIgnorePlugin([/\.js$/, /\.d\.[cm]?ts$/]),
],
```

### Hot Module Replacement

`ts-loader` doesn't officially support HMR. If you want to try it with `webpack-dev-server`, follow the [webpack HMR guide](https://webpack.js.org/guides/hot-module-replacement/), set [`transpileOnly`](#transpileonly) to `true`, and re-require the replaced module inside your HMR accept callback.

### The build doesn't fail on type errors

It should. If it doesn't, check that you aren't running webpack with an option that ignores errors, and that you haven't filtered the errors out with [`ignoreDiagnostics`](#ignorediagnostics) or [`reportFiles`](#reportfiles). See [this issue](https://github.com/TypeStrong/ts-loader/issues/108) for more background.

## Loader options

Most projects don't need any. TypeScript options belong in `tsconfig.json`; `ts-loader`'s own options go in the `options` property of the webpack rule:

```javascript
module.exports = {
  // ...
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        loader: 'ts-loader',
        options: {
          transpileOnly: true,
        },
      },
    ],
  },
};
```

#### transpileOnly

| Type      | Default Value |
| --------- | ------------- |
| `boolean` | `false`       |

Skips type checking, which makes compilation much faster. You lose type errors, so consider pairing it with fork-ts-checker-webpack-plugin (see [Faster builds](#faster-builds)). When you add fork-ts-checker-webpack-plugin to your webpack config, `transpileOnly` defaults to `true`.

Each file is compiled on its own, without knowledge of the other files, so the value of a `const enum` that is declared in another file can't be inlined:

- A `const enum` in a `.ts` file still works: it is compiled to an ordinary enum, and the file that uses it reads the value from that module when the code runs.
- A `const enum` that only exists as a declaration (in a `.d.ts` file, or with `declare`) doesn't work: nothing is emitted for it, the reference to it is left as it is, and the code fails when it runs with an error such as `MyModule is not defined`. Change it to an ordinary `enum` in a `.ts` file, or leave `transpileOnly` off for that project. The [`isolatedModules`](https://www.typescriptlang.org/tsconfig/#isolatedModules) compiler option makes TypeScript report such a use as an error (in your editor, or with fork-ts-checker-webpack-plugin).

For the same reason, an import that is only used as a type has to be recognisable as one from the file alone. This matters with [`emitDecoratorMetadata`](https://www.typescriptlang.org/tsconfig/#emitDecoratorMetadata): when a decorated class has a constructor parameter (or a decorated property or method) whose type is an imported interface, TypeScript emits a reference to that import at runtime, and webpack warns that it doesn't exist:

```
WARNING in ./src/index.ts
export 'IFoo' (imported as 'IFoo') was not found in './foo' (possible exports: Foo)
```

Import the interface with `import type { IFoo } from './foo'` and the warning goes. With `isolatedModules` on as well, TypeScript reports each such import as error `TS1272`.

With webpack 4, this option causes "export not found" warnings when you re-export a type:

```
WARNING in ./src/bar.ts
1:0-34 "export 'IFoo' was not found in './foo'
```

Without a full type check, TypeScript can't tell whether an imported name is a type, so it keeps the export. The extra export is harmless, so you can hide these warnings:

```javascript
module.exports = {
  // ...
  stats: {
    warningsFilter: /export .* was not found in/,
  },
};
```

#### configFile

| Type     | Default Value     |
| -------- | ----------------- |
| `string` | `'tsconfig.json'` |

Where to find your TypeScript config. This can be:

- a file name. `ts-loader` looks for it in the entry file's folder, then in each parent folder.
- a relative path, resolved relative to the entry file.
- an absolute path.

#### compilerOptions

| Type     | Default Value |
| -------- | ------------- |
| `object` | `{}`          |

Overrides compiler options from your `tsconfig.json`. Use the same format as the `compilerOptions` property in `tsconfig.json`:

```javascript
{
  test: /\.tsx?$/,
  loader: 'ts-loader',
  options: {
    compilerOptions: { target: 'es2020' },
  },
}
```

#### context

| Type     | Default Value                      |
| -------- | ---------------------------------- |
| `string` | the folder of your `tsconfig.json` |

An **absolute path** that relative paths in your TypeScript config are resolved against, such as `include`, `files`, `paths` and a relative `extends`. Use it when `configFile` points outside your project, for example at a config shared from an npm package, and its paths should still mean your project's folders.

#### ignoreDiagnostics

| Type       | Default Value |
| ---------- | ------------- |
| `number[]` | `[]`          |

TypeScript error codes to ignore, e.g. `[2307]`.

#### reportFiles

| Type       | Default Value |
| ---------- | ------------- |
| `string[]` | `[]`          |

Only report errors in files matching these glob patterns, which are relative to webpack's [`context`](https://webpack.js.org/configuration/entry-context/#context). Useful when some type definitions have errors that don't affect your app. Errors in your `tsconfig.json` are reported whatever the patterns are.

```javascript
{
  test: /\.tsx?$/,
  loader: 'ts-loader',
  options: { reportFiles: ['src/**/*.{ts,tsx}', '!src/skip.ts'] },
}
```

Write patterns with `/` on every platform, Windows included: a `\` in a pattern escapes the next character, so a pattern built with `path.join` matches nothing on Windows. A `*` doesn't cross folders, so `*.ts` only matches files directly in the folder the patterns are relative to; use `**/*.ts` to match files in sub-folders too.

#### appendTsSuffixTo / appendTsxSuffixTo

| Type                   | Default Value |
| ---------------------- | ------------- |
| `(RegExp \| string)[]` | `[]`          |

Patterns (regular expressions, or strings treated as regular expressions) matched against each file name. When a file name matches, `.ts` (or `.tsx`) is appended to it, so TypeScript treats the file as TypeScript whatever its extension.

This is useful for single-file components such as [Vue](https://vuejs.org/guide/scaling-up/sfc.html), whose `<script lang="ts">` blocks reach `ts-loader` under the `.vue` file name:

```javascript
const { VueLoaderPlugin } = require('vue-loader');

module.exports = {
  entry: './index.vue',
  output: { filename: 'bundle.js' },
  resolve: {
    extensions: ['.ts', '.vue'],
  },
  module: {
    rules: [
      { test: /\.vue$/, loader: 'vue-loader' },
      {
        test: /\.ts$/,
        loader: 'ts-loader',
        options: { appendTsSuffixTo: [/\.vue$/] },
      },
    ],
  },
  plugins: [new VueLoaderPlugin()],
};
```

Use `appendTsxSuffixTo` the same way for `<script lang="tsx">` blocks, with a `.tsx` rule.

##### Content mappers

TypeScript 7.1 can type check files such as `.vue` itself, through [content mappers](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/#content-mappers) registered under `contentMappers` in `tsconfig.json`. `ts-loader` doesn't support content mappers yet. They are new in TypeScript 7.1 and some of the mappers are only published as pre-releases, so support may come in a later release, once it is clearer what shape it should take.

Until then, `ts-loader` doesn't run them. If the config it uses has that setting, and the project has a file that one of the mappers handles (a `.vue` file that `include` matches or that another file imports, say), the type check fails the build with:

```
TS18068: Content mappers require the '--runExternalCode' command line flag to be enabled.
```

With [`transpileOnly`](#transpileonly) there is no type check, and so no `TS18068`. The build passes, unless `allowJs` is on and `include` matches a file that a mapper handles: then it fails with `TS6054`, which says that the file has an unsupported extension.

To keep content mappers for `tsc` and your editor, and to clear either error, give `ts-loader` a config of its own that extends yours and leaves them out:

```json
{
  "extends": "./tsconfig.json",
  "contentMappers": []
}
```

Save it as, say, `tsconfig.webpack.json`, and name it in the [`configFile`](#configfile) option:

```javascript
{
  test: /\.ts$/,
  loader: 'ts-loader',
  options: {
    appendTsSuffixTo: [/\.vue$/],
    configFile: 'tsconfig.webpack.json',
  },
}
```

`ts-loader` then handles those files as described above. What a content mapper adds, such as type checking a component's template, is reported by `tsc --runExternalCode` and your editor, not by the webpack build.

#### errorFormatter

| Type                                             | Default Value |
| ------------------------------------------------ | ------------- |
| `(message: ErrorInfo, colors: Colors) => string` | `undefined`   |

By default, `ts-loader` formats errors and warnings like this:

```
[tsl] ERROR in myFile.ts(3,14)
      TS4711: you did something very wrong
```

To use your own format, supply a function. `colors` is a small [`picocolors`](https://github.com/alexeyraspopov/picocolors)-backed helper that respects the [`colors`](#colors) option:

```javascript
function customErrorFormatter(error, colors) {
  const messageColor =
    error.severity === 'warning' ? colors.bold.yellow : colors.bold.red;
  return (
    'Does not compute.... ' +
    messageColor(Object.keys(error).map(key => `${key}: ${error[key]}`))
  );
}
```

The `error` object looks like this:

```json
{
  "code": 2307,
  "severity": "error",
  "content": "Cannot find module 'components/myComponent2' or its corresponding type declarations.",
  "file": "/path/to/project/app.ts",
  "line": 2,
  "character": 31,
  "context": "/path/to/project"
}
```

`file` is the absolute path of the file the error is in (empty if the error isn't tied to a file). `context` is webpack's [`context`](https://webpack.js.org/configuration/entry-context/#context) for a type error. For an error that ts-loader reports while it compiles a file, it is the folder of that file, as in v9: any error with `transpileOnly`, and an error in a `tsconfig.json` that can't be used. (A rebuild in watch mode that compiles no file reports the errors of such a `tsconfig.json` with webpack's `context`.)

#### colors

| Type      | Default Value |
| --------- | ------------- |
| `boolean` | `true`        |

Set to `false` to turn off colors in `ts-loader`'s messages and in the errors and warnings it reports. Colors are also turned off automatically when the terminal doesn't support them.

#### logLevel

| Type     | Default Value |
| -------- | ------------- |
| `string` | `warn`        |

Can be `info`, `warn` or `error`. `ts-loader`'s only console output is a couple of info messages: which TypeScript API and `tsconfig.json` it is using, and a notice if the compiler process fails to shut down cleanly. `info` shows them; `warn` and `error` hide them. TypeScript errors and warnings aren't affected; they are always reported through webpack.

#### logInfoToStdOut

| Type      | Default Value |
| --------- | ------------- |
| `boolean` | `false`       |

Writes the info messages from [`logLevel`](#loglevel) to stdout instead of stderr. The default keeps stdout clean for webpack's own output, e.g. `webpack --json`.

#### silent

| Type      | Default Value |
| --------- | ------------- |
| `boolean` | `false`       |

If `true`, `ts-loader` writes nothing to the console. Errors reported through webpack are not affected.

#### compiler

| Type     | Default Value  |
| -------- | -------------- |
| `string` | `'typescript'` |

Use a TypeScript package other than the one installed as `typescript`, such as a fork or a prerelease installed under an alias. The package must provide TypeScript's native API at `<compiler>/sync` and `<compiler>/fs` (for example `typescript/sync` and `typescript/fs`). Packages that only provide the classic compiler API, such as `ttypescript`, are not supported.

#### instance

| Type     | Default Value                     |
| -------- | --------------------------------- |
| `string` | derived from the loader's options |

Advanced. Forces files through separate TypeScript compiler instances, to keep parts of your code apart. If not set, rules with identical loader options share an instance and rules with different options get separate ones.

#### useCaseSensitiveFileNames

| Type      | Default Value                                                                |
| --------- | ---------------------------------------------------------------------------- |
| `boolean` | detected from the filesystem your `tsconfig.json` is on (`false` on Windows) |

Whether file paths are case-sensitive. By default `ts-loader` checks the filesystem your `tsconfig.json` is on, as `tsc` does (so the default macOS volume is case-insensitive). Set this to override the detected value.

#### allowTsInNodeModules

| Type      | Default Value |
| --------- | ------------- |
| `boolean` | `false`       |

By default, `ts-loader` won't compile `.ts` files in `node_modules`. You shouldn't normally need to, but if you do, set this option. Every `.ts` file in `node_modules` that webpack sends to `ts-loader` is then compiled, whatever your `tsconfig.json`'s `files` or `include` say (unlike v9). To limit which packages are compiled, narrow the webpack rule with `include`:

```javascript
{
  test: /\.tsx?$/,
  include: [path.resolve(__dirname, 'src'), path.resolve(__dirname, 'node_modules/my_module')],
  loader: 'ts-loader',
  options: { allowTsInNodeModules: true },
}
```

See also: [microsoft/TypeScript#12358](https://github.com/Microsoft/TypeScript/issues/12358).

#### resolveModuleName

| Type                                                                                                                                                                              | Default Value |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `(moduleName: string, containingDirectory: string, context: ResolveModuleNameContext) => { resolvedFileName: string; originalPath?: string; packageId?: PackageId } \| undefined` | `undefined`   |

A function that resolves the modules TypeScript imports, for projects where TypeScript's own resolution isn't enough. Return the file a module resolves to, or `undefined` to leave it to TypeScript's own resolution. It has no effect with `transpileOnly`, which resolves nothing.

```javascript
options: {
  resolveModuleName: (moduleName, containingDirectory, context) => {
    if (moduleName === 'foo') {
      // resolve 'foo' as TypeScript would resolve this path
      return context.resolveDefault(path.join(__dirname, 'packages/foo'));
    }
  },
}
```

`context` has:

- `resolveDefault(moduleName?, containingDirectory?)` - TypeScript's own resolution. Both arguments default to the ones being resolved.
- `resolutionMode` - whether the import is resolved as ESM or CommonJS, where that matters.
- `compilerOptions` - the compiler options in use.

The signature changed in v10. v9 called the function with `(moduleName, containingFile, compilerOptions, compilerHost, parentResolver)`; TypeScript's native API says which directory an import is in, not which file, and has no compiler host. ts-loader reports an error if the function takes more than three parameters.

If the function throws, or returns something other than an object with a `resolvedFileName` (or `undefined`), ts-loader reports an error that names the option and resolves that import as TypeScript would. In a TypeScript webpack config, the type of `context` is `loader.ResolveModuleNameContext`, with `loader` being the default import of `ts-loader`.

What it costs:

- TypeScript calls the function from its own process, and each call is a round trip to Node: about 0.1ms a call on the projects measured, before any work the function does. Imports inside the type declarations in `node_modules` are resolved through it too.
- A rebuild that only changes a file's contents doesn't call it; TypeScript keeps the resolutions it has.
- A rebuild that adds or removes an import makes TypeScript resolve every import again. On a 300-module project that rebuild took two to three times as long as without the option.
- Keep the function cheap, and return `undefined` early for the names it doesn't handle.

Known limits:

- An error in the function while resolving an import that TypeScript adds itself isn't reported by naming the option. That is `tslib` under `importHelpers`, and probably the JSX runtime under `jsx: react-jsx`. TypeScript's own error (for example TS2354) is still reported.
- A v9 function has to be rewritten, including one supplied by a plugin such as a Yarn Plug'n'Play helper. The new signature has not been tested with any such plugin.
- A module can't be marked as deliberately unresolved: `undefined` always means "use TypeScript's own resolution".

### v9 options that v10 removes

`ts-loader` v10 rejects these v9 options with an "unexpected loader option" error. A build that needs one of them should stay on v9.

- **`getCustomTransformers`** - custom TypeScript transformers. TypeScript's native API doesn't support custom transformers.
- **`happyPackMode`** - for running ts-loader in worker processes, with [thread-loader](https://github.com/webpack/thread-loader) or HappyPack. v10 can't run in thread-loader's workers: it needs webpack's compiler, which a loader in a worker doesn't have, so a build with thread-loader in front of ts-loader fails. For faster builds, see [Faster builds](#faster-builds).
- **`experimentalWatchApi`** and **`experimentalFileCaching`** - TypeScript's native API takes the place of the classic watch API, and does its own caching.
- **`onlyCompileBundledFiles`** - TypeScript's native API always loads the files your `tsconfig.json` names, so v10 type checks them all. To leave files out, narrow `files`, `include` or `exclude` in the `tsconfig.json` that ts-loader uses (see [`configFile`](#configfile)).
- **`resolveTypeReferenceDirective`** - a custom resolver for type reference directives (used for things like Yarn Plug'n'Play). TypeScript's native API has no hook for it. `resolveModuleName` does work, with a new signature; see [resolveModuleName](#resolvemodulename).

One v9 option is still accepted and has no effect:

- **`projectReferences`** - in v10, TypeScript's native API follows [project references](https://www.typescriptlang.org/docs/handbook/project-references.html) in your `tsconfig.json` without this option, and setting it gives a warning. v10 does not build referenced projects to disk the way `tsc --build` does. For v9 behaviour, see the [Project References Guide](REFERENCES.md).

## Contributing

This is your TypeScript loader! We want you to help make it even better. Please feel free to contribute; see the [contributor's guide](CONTRIBUTING.md) to get started.

## History

`ts-loader` was started by [James Brantly](https://github.com/jbrantly), since 2016 [John Reilly](https://github.com/johnnyreilly) has been taking good care of it. If you're interested, you can [read more about how that came to pass](https://johnnyreilly.com/but-you-cant-die-i-love-you-ts-loader).

## License

MIT License
