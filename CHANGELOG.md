# Changelog

## 10.0.0-rc.2

- [Fix type errors put on no module, reported twice or missed, when the request has a fragment or the project's path has a `#` in it, and test the declaration files of a cached file outside `tsconfig.json`](https://github.com/TypeStrong/ts-loader/pull/1788) - thanks @johnnyreilly

- A type error that the check at the end of the build finds in a file webpack didn't compile in that build (its module came from the persistent cache, say) is put on the file's module when the module was requested with a fragment (`./file.ts#fragment`), or when a folder of its path has a `#` in its name. Before, it was reported on no module, so without the line that names the module and the modules that import it. webpack's name for such a module is not the path of its file, and ts-loader looked for the module by that name.
- For the same reason, under a folder with a `#` in its name, a new process no longer reports twice the error of a module that webpack takes from its persistent cache, nor goes on reporting it once it is fixed.
- Under a folder with a `#` in its name, a block that a `.vue` file loses in watch mode (its template, say) is taken away from TypeScript, so a file that still imports it gets its `TS2307`. Before, the build passed: ts-loader works out that a block has gone from the requests of the modules, and didn't recognise the file in them.
- With `declaration` and webpack's persistent cache, a new process emits the `.d.ts` file of a file `tsconfig.json` doesn't include whose module comes from the cache. [#1787](https://github.com/TypeStrong/ts-loader/pull/1787) fixed this, and it now has a test.

- [Fix a type error missed, and a false one reported, in a new process that takes a file outside `tsconfig.json` from webpack's persistent cache](https://github.com/TypeStrong/ts-loader/pull/1787) - thanks @johnnyreilly

- With webpack's persistent cache (`cache: { type: 'filesystem' }`), a new process reports the type error that a change causes in a file `tsconfig.json` doesn't include (a file of a linked package, or another webpack entry) when webpack takes that file's module from the cache and doesn't compile it again. Before, the build passed, and the error was only reported once the file itself was compiled again: ts-loader checks such a file in a program of its own, and only compiling the file put it there. A file that is in no program is not checked.
- For the same reason, no false `TS2304: Cannot find name '...'` in such a process for a file that uses a global declared by a file `tsconfig.json` doesn't include, when the module of the declaring file comes from the cache.

- [Fix a type error missed, a false one reported, and declaration files not emitted, for a file of a linked package](https://github.com/TypeStrong/ts-loader/pull/1786) - thanks @johnnyreilly

- With webpack's persistent cache (`cache: { type: 'filesystem' }`), a new process reports the type error that a change causes in a file of a linked package (`npm link`, a workspace) that another loader changes before ts-loader, when webpack takes that file's module from the cache and doesn't compile it again. Before, the error was only reported once the file itself was compiled again: ts-loader gave TypeScript the file's text back, but left it a file of an external library, which is not checked.
- No false `TS2304: Cannot find name '...'` in a file of a linked package that uses a global declared by a file `tsconfig.json` doesn't include (another webpack entry with a `declare global` block, say). The file was compiled with that declaration and then checked at the end of the build without it.
- With `declaration`, the `.d.ts` files of a linked package's files that ts-loader compiles are emitted, as in ts-loader 9 and as for any other file it compiles. Before, only the JavaScript was. Without `outDir` or `declarationDir` they are written beside their sources, in the linked package's folder, and an error in emitting one is reported.

- [Fix six more problems found in a review of the rewrite: linked packages, the errors of a broken `tsconfig.json`, renamed files and errors that outlived their fix](https://github.com/TypeStrong/ts-loader/pull/1782) - thanks @johnnyreilly

- The TypeScript source of a linked package (`npm link`, or a workspace package: one that `node_modules` holds as a link to a folder outside it) is compiled when a project file imports it and `tsconfig.json` doesn't include it, as in ts-loader 9. Before, the build failed with "TypeScript emitted no output for ...": webpack names such a file by its real path, and TypeScript, which found it through `node_modules`, emits nothing for a file of an external library. A file that imports one is also checked again when the linked file changes.
- The errors of a `tsconfig.json` that can't be used (`TS6046` for an unknown `target`, say) are reported in two builds that only said "error while parsing tsconfig.json": the build of a project that has a file webpack doesn't bundle, and a rebuild in watch mode after a valid config became invalid. While the config can't be used, a rebuild reports its errors and not the type errors found before it broke, which nothing checks again until it is mended; the config's errors are also reported by a rebuild in which no file is compiled, when only a file webpack doesn't bundle changed.
- In watch mode on webpack 5, renaming a project file that webpack doesn't bundle no longer reports `TS6053: File '...' not found` for its old name, on that rebuild and every one after it. The same held for deleting such a file in the rebuild that added another.
- A type error goes when what fixes it is in a file that the file with the error doesn't import: a global declaration, a `declare global` block, a module augmentation. Before, in watch mode, the error stayed until the file with the error was itself changed. A file with errors is now checked again in every rebuild, as in ts-loader 9, whatever changed. Not in a build where ts-loader compiles a file that TypeScript can't read from disk itself: one whose extension it doesn't read (a `.vue` file, or a file that another loader turns into TypeScript), with or without `appendTsSuffixTo`, or a virtual module. Checking a file again there can change the type of its import of such a file from the one a declaration (`declare module '*.vue'`) gave it.
- In watch mode on webpack 5, putting back a deleted project file that webpack doesn't bundle (a `.d.ts` file of global declarations, say) starts a rebuild. Before, the errors its deletion caused stayed until something else changed: webpack stops watching a file once it is deleted, and no module imports such a file. In a build that compiles a file TypeScript can't read from disk itself (see above), the rebuild starts, but those errors still stay until the file that has them changes, as files with errors are not checked again there.
- A custom [`errorFormatter`](README.md#errorformatter) is given webpack's `context` as the `context` of every type error. Before, a type error found as its file was compiled had the folder of that file instead, and one found by the check at the end of the build had webpack's `context`, so two errors of one build could come with different ones. Errors reported with `transpileOnly`, and those of a `tsconfig.json` that can't be used when a file's compile reports them, keep the folder of the file being compiled, as in ts-loader 9.
- The README lists four more v9 options that v10 removes (`happyPackMode`, `experimentalWatchApi`, `experimentalFileCaching` and `onlyCompileBundledFiles`) under [v9 options that v10 removes](README.md#v9-options-that-v10-removes), and says that ts-loader can't run in thread-loader's workers.

- [Fix twelve problems found in a review of the rewrite: `reportFiles`, files that other loaders bundle, declaration errors, hashed output names and more](https://github.com/TypeStrong/ts-loader/pull/1779) - thanks @johnnyreilly

- `reportFiles` patterns are matched against a file's path from webpack's `context`, as the README's example has them. Before, a file's errors were matched against its path from its own folder when the file was compiled, so `reportFiles: ['src/**/*.ts']` reported no error of a file under `src` unless the file was checked again at the end of the build, and `'!src/skip.ts'` left nothing out.
- `reportFiles` no longer hides errors in `tsconfig.json`. With the option set, a config that couldn't be used failed the build with only "error while parsing tsconfig.json", and a compiler option error such as `TS5053` wasn't reported at all.
- A project file that webpack bundles without ts-loader is type checked, as it is by `tsc`: a `.js` file of a project with `allowJs` and `checkJs`, say, when the rule for ts-loader only matches `.ts` files. Before, its errors were missed. Only project files that webpack didn't bundle at all were checked this way.
- Errors that TypeScript only finds when it writes a file's declarations are reported, such as `TS4094` for an exported anonymous class with a private member. Before, as in ts-loader 9, a build with `declaration` on passed where `tsc` failed.
- A compiler that builds again after its watch was closed (`watching.close()`, then `compiler.watch()` or `compiler.run()`) no longer reports "The TypeScript compiler process stopped unexpectedly". ts-loader ends its TypeScript process when webpack closes the compiler, and now starts another for the next build without taking the first one's end for a crash.
- A child compiler, which a plugin makes to compile entries of its own, no longer leaves a TypeScript process running after every build. webpack never says that a child compiler is closed, so its process now ends with its compilation.
- Hashed output names (`[chunkhash]`, `[fullhash]`, and `[contenthash]` with `optimization.realContentHash: false`) no longer depend on the folder the project is in, or on whether webpack took modules from its persistent cache. What ts-loader tells webpack about a module, which webpack hashes, held the absolute paths of the files its types depend on, described such a file differently once the same process had compiled it, and counted the edits made to the module's own file during a watch. It is now made from the text of the files alone, so these names change with any change to the text of a module or of a file its types depend on, even one that leaves the emitted JavaScript as it was. `[contenthash]`, as webpack makes it by default, is not affected.
- With `transpileOnly`, `TS5011` ("The common source directory of 'tsconfig.json' is ...") is no longer reported. Only a program of the whole project can tell, and `transpileOnly` compiles one file at a time: for a config with `outDir` or `declarationDir` and no `rootDir`, it was reported for projects that `tsc` compiles without error, when a file was in a sub-folder or when webpack was started from another folder than the one `tsconfig.json` is in.
- With `transpileOnly` and `isolatedDeclarations`, declaration files go into `declarationDir` (or `outDir`) when the config has no `rootDir`, laid out as the sources are from the folder of `tsconfig.json`, which is where `tsc` writes them. Before, they were written beside their source files unless `rootDir` was set.
- Files that a loader running before ts-loader adds as dependencies of a module (with `this.addDependency`) are kept when type checking, so a change to one compiles the module again. They were dropped, as in ts-loader 9. A `this.cacheable(false)` from such a loader is kept too.
- TypeScript is no longer asked to load the `tsconfig.json` nearest to a file as well as the config that `configFile` names. A build that uses `tsconfig.webpack.json`, say, beside a `tsconfig.json` that includes more files, had both projects in memory.

- [Give TypeScript the files it can't read from disk again when webpack takes their modules from its persistent cache](https://github.com/TypeStrong/ts-loader/pull/1777) - thanks @johnnyreilly

- With webpack's persistent cache (`cache: { type: 'filesystem' }`), a file that imports a `.vue` file no longer gets a false `TS2307: Cannot find module` when it is compiled again and webpack takes the `.vue` file's modules from the cache. TypeScript only has a `.vue` file's script from ts-loader, and a build that took its module from the cache never ran ts-loader on it.
- The same holds for a file that another loader changes before ts-loader: a file that imports it is checked against the text webpack compiled, not the text on disk, when its module comes from the cache.
- ts-loader now keeps the text of such a file with its module, so webpack's persistent cache holds it too. A file another loader changed is checked again in every new process, as before, and now against the text webpack compiled. A `.vue` file's script keeps the type errors webpack stored with its module, unless something it imports has changed in the build: it is then checked again. An import that a `declare module '*.vue'` declaration answers is not affected: it keeps the declared type, as in a build with an empty cache.

- [Report a file's errors once, on one of its modules, and say how to use a tsconfig that has content mappers](https://github.com/TypeStrong/ts-loader/pull/1773) - thanks @johnnyreilly

- With vue-loader, a `.vue` file's type errors are reported once. Before, each was reported twice: vue-loader makes two webpack modules of each block of the file, and ts-loader reported the block's errors for both.
- A file that webpack compiles as more than one module (in two [layers](https://webpack.js.org/configuration/entry-context/#entry-descriptor), say) has its type errors reported once, not once for each module. That also holds for a build that takes the modules from webpack's persistent cache (`cache: { type: 'filesystem' }`).
- With webpack's persistent cache, a file's type errors are still reported when its module is taken from the cache and another loader had reported an error on that module too (a linter that runs before ts-loader, say). Before, they were lost, so such a build could pass with type errors in it. The error count webpack's stats show for such a module now includes its type errors.
- The README says what to do when your `tsconfig.json` registers TypeScript 7.1 content mappers, which fail a ts-loader build with `TS18068`: see [Content mappers](README.md#content-mappers).

## 10.0.0-rc.1

- [Move to the TypeScript 7.1 release candidate and use its diagnostic helpers](https://github.com/TypeStrong/ts-loader/pull/1771) - thanks @johnnyreilly

- The minimum supported TypeScript version is now 7.1.1-rc, the TypeScript 7.1 release candidate. The 7.1 beta is no longer supported: ts-loader now uses `flattenDiagnosticMessage` and `sortAndDeduplicateDiagnostics` from `typescript/sync`, which the beta does not have.
- The `typescript` peer dependency range is now `>=7.1.1-rc || >=7.2.0-0`. It was `>=7.1.0-beta`, which did not admit the release candidate or `typescript@next`.
- A file's errors are reported in file order: by position, then by error code. Before, they came in the order TypeScript's API returns them, which puts syntax errors ahead of type errors.
- Two errors at the same place with the same code and text are both reported if they differ in their elaboration or related information. Before, the second was dropped.

- [Remove the `getCustomTransformers`, `resolveModuleName` and `resolveTypeReferenceDirective` options](https://github.com/TypeStrong/ts-loader/pull/1771) - thanks @johnnyreilly

- **Breaking:** the `getCustomTransformers`, `resolveModuleName` and `resolveTypeReferenceDirective` loader options are removed. Setting one now fails the build with an "unexpected loader option" error. The betas accepted them and did nothing with them, so a build that relied on one succeeded with different output and no notice. TypeScript's native API has no custom transformers, and ts-loader passes it no custom resolvers; a build that needs either should stay on ts-loader 9.
- Setting `projectReferences: true` now gives a warning that the option has no effect. Project references in `tsconfig.json` are followed without it, and ts-loader does not build referenced projects to disk the way `tsc --build` does.

See [v9 options that v10 removes](README.md#v9-options-that-v10-removes).

## 10.0.0-beta.2

- [Keep type errors when webpack's persistent cache is used, and say which TypeScript version is needed](https://github.com/TypeStrong/ts-loader/pull/1731) - thanks @johnnyreilly

- With `cache: { type: 'filesystem' }`, a build that compiled some files and took the rest from the cache dropped the type errors of the files it took from the cache. The build could pass with type errors in it. Files taken from the cache are now type checked again in such a build, so their errors are reported, including ones that have appeared or gone since they were cached. A build that takes every file from the cache doesn't run ts-loader, and still reports the errors the cache holds.
- When the installed TypeScript is older than 7.1, the error now says so, names the version found, and points to ts-loader 9. Before, it only said that `typescript/sync` could not be found.

- [Stop per-file work growing with the project; fix `reportFiles` on Windows and the minimum Node.js version](https://github.com/TypeStrong/ts-loader/pull/1734) - thanks @johnnyreilly

- Type-checked builds of large projects are much faster. For every file it compiled, ts-loader fetched the project's whole file list twice and created a new TypeScript snapshot, so build time grew with the square of the project's size. The list is now kept while it can't have changed, and a file only gets a snapshot update when its contents are new to TypeScript. A 4,800-file cold build went from 67s to 11s; a 300-file one from 1.6s to 1.2s. This applies to files that reach ts-loader as they are on disk. Where another loader changes a file first (Babel, Vue, a preprocessor), that file is handled as before, so such projects gain little.
- On Windows, `reportFiles` patterns with a folder in them, such as `src/**/*.ts` or `!src/skip.ts`, now match. Before, only patterns without a `/` did. Patterns now work as they do on other platforms, so one without a folder, such as `*.ts` or `!skip.ts`, no longer matches files in sub-folders on Windows; use `**/*.ts` for that. Patterns must be written with `/`; one written with `\` still matches nothing.
- When the TypeScript compiler process is restarted after dying, it is told again the contents of files that another loader changed before ts-loader, or that aren't on disk (such as a Vue file's script). Before, it read them from disk, so files that used them could get the wrong type errors.
- With webpack 4 in watch mode, deleting a file is now noticed when type checking. webpack 4 doesn't report removed files, so TypeScript went on seeing a deleted file that ts-loader had compiled, and imports of it raised no error. ts-loader now checks for itself, and starts a fresh TypeScript process when such a file has gone.
- A package named by the `compiler` option must now provide `<compiler>/fs` as well as `<compiler>/sync`. Before, `typescript/fs` was always taken from the package installed as `typescript`.
- The minimum Node.js version is 22.12, not 22.0: earlier versions can't load TypeScript's API, and now get an error that says so.

- [Fix type checking of virtual modules, and of builds after the TypeScript process is replaced](https://github.com/TypeStrong/ts-loader/pull/1741) - thanks @johnnyreilly

- A module that only exists in webpack's input file system, such as one from a virtual-modules plugin, can be imported without a false `TS2307: Cannot find module` error. Before, a file compiled ahead of the virtual module it imports kept that error. In watch mode such a module is also no longer dropped when webpack's watcher, which looks at the disk, reports it as removed, and its contents are given again to a TypeScript process that is restarted.
- When the TypeScript compiler process is replaced, files that webpack compiles but the tsconfig doesn't include are still checked again when something they depend on changes. Before, their type errors could go stale until they were next compiled.
- When the TypeScript compiler process dies during type checking, the errors that build missed are reported by the next build even if it compiles no TypeScript file. Before, they waited for a build that did.
- In watch mode, a file that TypeScript knows under a name ts-loader made up (a `.vue` file with `appendTsSuffixTo`, or any file without a TypeScript extension) is no longer watched under that name. webpack reported the name as removed after the first build, which started a rebuild of its own and could make imports of the file fail with `TS2307` or lose their types until it was next compiled. With `appendTsSuffixTo` and vue-loader, a change to a `.vue` file's script is also compiled again: its module depended on the suffixed name, not on the file, and was left out of the rebuild.
- With webpack 4 in watch mode, a deleted file is now noticed in two more cases: when a file of the same name without `.ts` or `.tsx` exists beside it (`schema.graphql.ts` beside `schema.graphql`), and when the rebuild that follows compiles nothing through ts-loader.

- [Keep a Vue file's script and template apart](https://github.com/TypeStrong/ts-loader/pull/1743) - thanks @johnnyreilly

- With vue-loader, a `.vue` file with `<script lang="ts">`, whose template is then compiled to TypeScript as well, no longer gives files that import it a false `TS1192: Module has no default export`. The script and the compiled template both reach ts-loader as the same file, and whichever was compiled last was what TypeScript saw for it. The script now keeps the file's name and the template gets its own.

- [Make fewer requests to the TypeScript process when type checking](https://github.com/TypeStrong/ts-loader/pull/1751) - thanks @johnnyreilly

- Type-checked builds are faster. A compiled file's errors and output are now fetched from the TypeScript process in one request, not three, and the check at the end of each build fetches its files' errors in batches. With 300 files, a cold build took about 10% less time and a rebuild after changing a widely imported file about 25% less.
- With the `compilerOptions` or `context` loader option, a compiled file no longer sorts and compares the project's whole list of root files. That work grew with the square of the project's size.
- No change in behaviour is intended. `src/` was reorganised to remove duplicated code.

- [Ask the TypeScript process for less on each build](https://github.com/TypeStrong/ts-loader/pull/1752) - thanks @johnnyreilly

- Type-checked builds are faster. To tell a project's own files from library files, ts-loader asked the TypeScript process for every file in the program and was sent each one's syntax tree, libraries included; it now asks only for what it needs to know, in one request. What a compiled file imports is now resolved in the request that compiles it, not in one more. With 300 files, a cold build took up to about 20% less time and a rebuild after changing a widely imported file about 5% less.
- Type checking a project with more than about 120,000 imports no longer fails with `Maximum call stack size exceeded`. It did whenever all of those imports were resolved at once, which a build did for the files webpack doesn't bundle, and for every other file after one was created in watch mode.
- A package named by the `compiler` option must now export `all` from `<compiler>/sync`, as TypeScript 7.1 does.

- [Stop reading every recompiled file from disk on a rebuild](https://github.com/TypeStrong/ts-loader/pull/1756) - thanks @johnnyreilly

- In watch mode, a type-checked rebuild no longer reads from disk every file it compiles. When a widely imported file changes, each file that imports it is compiled again with the text it had before, and since the virtual modules fix above ts-loader read every one of them from disk, to see whether what it had been handed was what the disk holds. It now looks at a file on disk when it first compiles it, when the text it is handed has changed, or when webpack's watcher has reported the file, and otherwise keeps what it found the last time. With 300 files, 157 of which import the changed one, a rebuild made 158 such reads and now makes 1, and took roughly 5% to 18% less time on macOS and Windows and 1% to 3% less on Linux.

- [Report a file's errors once, on the module that compiled it](https://github.com/TypeStrong/ts-loader/pull/1760) - thanks @johnnyreilly

- A file without a TypeScript extension that `appendTsSuffixTo` doesn't match (a `.custom` or `.graphql` file sent through ts-loader, say) has its type errors reported once. Before, each was reported twice, the second time under the file's name with `.ts` added, and that copy stayed after the file was fixed.
- With vue-loader and webpack's persistent cache (`cache: { type: 'filesystem' }`), the type errors of a `.vue` file's template, and of its script when `appendTsSuffixTo` matches the file, are still reported when the file is taken from the cache. Before, they were lost, so such a build could pass with type errors in it. A template's errors are now shown with the module they are in (`./component.vue?vue&type=template&ts=true`) and what imports it.

- [Keep TypeScript in step with files that webpack no longer compiles](https://github.com/TypeStrong/ts-loader/pull/1761) - thanks @johnnyreilly

- With webpack 5 in watch mode, a file that ts-loader compiled and that is then deleted stays deleted for type checking. Before, files that import it reported `TS2307: Cannot find module` at first, and lost the error the next time they were checked, although the file was still gone. When the file is put back, that is noticed even if no module imports it.
- With webpack 5 in watch mode, a change to a file that ts-loader compiled earlier and webpack no longer bundles (nothing imports it now except for its types, or only the tsconfig includes it) is seen by type checking. Before, files that import it went on being checked against the text it had when it was last compiled.

- [Check the whole project again after the TypeScript process dies](https://github.com/TypeStrong/ts-loader/pull/1762) - thanks @johnnyreilly

- When the TypeScript compiler process dies and is replaced, the next type check covers every file of the project. Before, it only covered the files that import one compiled since, found from what the new process knows. A file whose import had been deleted in the build the process died in kept its clean result, with no `TS2307: Cannot find module`, until it was next edited.
- A build no longer fails with `no project found for opened file` when a file that was compiled in a build the process died in has been deleted before the next build.

- [Forget a block its `.vue` file no longer has](https://github.com/TypeStrong/ts-loader/pull/1763) - thanks @johnnyreilly

- With vue-loader in watch mode, a template that is removed from its `.vue` file is no longer type checked, or seen by other files, for the rest of the watch.
- While nothing imports a `.vue` file, neither its script's type errors nor its template's are reported; they are reported again when it is imported. Before, the template's were held back and the script's were not. The same now holds for any file ts-loader compiles that has no TypeScript extension.

- [Keep a real file apart from a file whose made-up name it has](https://github.com/TypeStrong/ts-loader/pull/1764) - thanks @johnnyreilly

- In watch mode, changing or deleting a file with no TypeScript extension, such as `schema.graphql`, no longer tells TypeScript that the file of that name with `.ts` added (`schema.graphql.ts`) has changed or gone. After a deletion the build could fail with `no project found for opened file`. This applied whichever loader handled the first file.
- When ts-loader compiles a file with no TypeScript extension and a real file has that name with `.ts` added, files that import the real file are type checked against it. Before, they were checked against what ts-loader had compiled for the other file.

## 10.0.0-beta.1

- [Report full error messages and option errors, and survive a dead compiler process](https://github.com/TypeStrong/ts-loader/pull/1726) - thanks @johnnyreilly

Fixes for the TypeScript 7.1 API integration:

- Error messages include their elaboration again (the indented "Types of parameters ... are incompatible" lines), which 10.0.0-beta.0 dropped.
- Compiler option errors, such as an option TypeScript 7 has removed, are reported when type checking and not only with `transpileOnly`.
- With `transpileOnly`, a compiler option error is reported once per build, not once per file as well.
- In watch mode, a change to `tsconfig.json` is picked up on the next rebuild when type checking. Before, the TypeScript project kept the options it started with.
- If the TypeScript compiler process dies, ts-loader starts a new one and adds a warning to the build. Before, every later build of a watch session failed.

- [Restore the `compilerOptions` and `context` loader options](https://github.com/TypeStrong/ts-loader/pull/1727) - thanks @johnnyreilly

Both were removed in 10.0.0-beta.0 and work again as they did in v9. `compilerOptions` overrides compiler options from `tsconfig.json`. `context` is an absolute path that relative paths in the TypeScript config are resolved against; with it set, a relative `extends` in the root config is also resolved against it.

- [Emit declarations once per build, check new files, and drop orphaned source map options](https://github.com/TypeStrong/ts-loader/pull/1728) - thanks @johnnyreilly

More fixes for the TypeScript 7.1 API integration:

- With `declaration` or `composite`, builds are much faster: declarations are emitted once per build, not for every project file on every file compiled. A 300-file build went from 16s to 1.2s.
- In watch mode, a file created under the tsconfig's `include` that webpack doesn't bundle is now type checked. Its errors appear on the next rebuild.
- When the `compilerOptions` loader option turns off an option that others in `tsconfig.json` depend on, those are dropped too, so the override alone doesn't cause TS5051 or TS5069. This covers `sourceMap`, `inlineSourceMap` and `declarationMap` (for `inlineSources`, `sourceRoot`, `mapRoot`) and `declaration` (for `declarationMap`, `declarationDir`, `emitDeclarationOnly`).

- [Only parse the config for new files when a project folder has changed](https://github.com/TypeStrong/ts-loader/pull/1729) - thanks @johnnyreilly

Looking for newly created files no longer costs a config parse on every rebuild; it cost a few milliseconds per rebuild, mostly on Windows.

## 10.0.0-beta.0

- [Support TypeScript 7.1 API](https://github.com/TypeStrong/ts-loader/pull/1704) - thanks @johnnyreilly

This is a ground-up rewrite of ts-loader's compilation engine. Instead of driving TypeScript's classic `LanguageService` / `Program` / watch APIs, ts-loader now compiles exclusively through TypeScript's new native `typescript/sync` API (https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-beta/#typescript-7.1-api) - the legacy compiler API integration has been removed entirely.

### Breaking changes:

- Minimum supported TypeScript version is now 7.1+ (up from 3.6.3+). Until TypeScript 7.1 has a stable release, that means the 7.1 beta or later.
- Minimum supported Node.js version is now 22.x+ (up from 12.x+).
- The `compiler` option must now resolve to a package exposing a `<compiler>/sync` entry point (the TypeScript native API). Drop-in classic-API compilers (e.g. `ttypescript`) are no longer supported.
- Removed the `compilerOptions` loader option. (Restored in 10.0.0-beta.1.)
- Removed the `context` loader option. (Restored in 10.0.0-beta.1.)
- Removed the `happyPackMode` loader option - HappyPack / thread-loader based parallelisation is no longer supported this way.
- Removed the `experimentalFileCaching` loader option; there's no equivalent under the native API's own caching model.
- Removed the `experimentalWatchApi` loader option, now that the native API supersedes TypeScript's classic watch API.
- Removed the `onlyCompileBundledFiles` loader option; the native API always resolves a project's own root files and offers no hook to restrict them to what webpack actually bundles.
- Info-level log messages are now written to stderr by default, as documented; previously they always went to stdout regardless of `logInfoToStdOut`. Set `logInfoToStdOut: true` to keep them on stdout.
- `errorFormatter`'s `colors` argument is now a small [`picocolors`](https://github.com/alexeyraspopov/picocolors)-backed helper object instead of a `chalk` instance; `chalk` has been dropped as a runtime dependency in favour of `picocolors`.

### Not supported yet

- `getCustomTransformers` is still accepted for backwards compatibility but is now inert. The native API doesn't expose equivalent extension points for custom transformers. It is possible that the API will support these in future, and so the option has been left in place for now, but it will be removed if the API never exposes them.
- `resolveModuleName` and `resolveTypeReferenceDirective` are still accepted for backwards compatibility but are now inert. Support for custom resolvers is available: https://github.com/microsoft/TypeScript/pull/64299 - however it is not clear this is a feature generally used by ts-loader users and so has not been implemented at present.
- Project references in `tsconfig.json` are followed by the native API. The `projectReferences` loader option is accepted but has no effect, and v10 doesn't build referenced projects to disk the way `tsc --build` does.

## 9.6.2

- [chore: trim runtime dependencies — remove enhanced-resolve/semver, swap micromatch → picomatch](https://github.com/TypeStrong/ts-loader/pull/1701) - thanks @johnnyreilly

Officially ts-loader has supported 3.6.3+ versions of TypeScript. This change means that certain scenarios with older versions of TS will now certainly fail. If anyone is actually using these versions it would be surprising.

## 9.6.1

- [fix: rspack support](https://github.com/TypeStrong/ts-loader/pull/1699) - thanks @johnnyreilly and @bhollis

## 9.6.0

- [feat: add webpack 4 support back](https://github.com/TypeStrong/ts-loader/pull/1697) - thanks @johnnyreilly and @tweet

## 9.5.7

- [fix: TS5011 errors with TypeScript 6.0: transpileModule called with rootDir: undefined](https://github.com/TypeStrong/ts-loader/pull/1679) [#1678] - thanks @julioz and @errorx666
- [feat: migrate to trusted publishing](https://github.com/TypeStrong/ts-loader/pull/1680) - thanks @johnnyreilly

Skipping 9.5.5-9.5.6 due to publishing issues

## 9.5.4

- [chore: typescript 5.9 upgrade](https://github.com/TypeStrong/ts-loader/pull/1676) - thanks @johnnyreilly

Skipping 9.5.3 due to a publishing issue

## 9.5.2

- [fix: add more detailed error messages](https://github.com/TypeStrong/ts-loader/pull/1665) - thanks @hai-x

## 9.5.1

- [fix: inputSourceMap can be null](https://github.com/TypeStrong/ts-loader/pull/1639) [#1638] - thanks @johnnyreilly and @michaeltford

## 9.5.0

- [Feature: map the input source map in case ts-loader is used in a loader pipeline](https://github.com/TypeStrong/ts-loader/pull/1626) - thanks @Ka0o0 and @bojanv55

## 9.4.4

- [Bug fix: let users override skipLibCheck](https://github.com/TypeStrong/ts-loader/pull/1617) - thanks @haakonflatval-cognite

## 9.4.3

- [Bug fix: add config file as build dependency](https://github.com/TypeStrong/ts-loader/pull/1611) - thanks @alexander-akait

## 9.4.2

- [Bug fix: Use custom transformer when building solution references](https://github.com/TypeStrong/ts-loader/pull/1550) [#1025] - thanks @feosuna1

## 9.4.1

- [Hotfix: Disable `enhanced-resolve`](https://github.com/TypeStrong/ts-loader/pull/1505) - thanks @manuth

## v9.4.0

- [Add Support for Resolving `.cjs`, `.mjs`, `.cts` and `.mts` Files](https://github.com/TypeStrong/ts-loader/pull/1503) [#1503] - thanks @manuth

## v9.3.1

- [Bug fix: Generate declaration files for js files if allowJs is set to true](https://github.com/TypeStrong/ts-loader/pull/1483) [#1260] - thanks @hediet and @mvilliger

## v9.3.0

- [simplify configuration for fork-ts-checker-webpack-plugin](https://github.com/TypeStrong/ts-loader/pull/1451) - thanks @piotr-oles

## v9.2.9

- [make v9 latest following v8 release](https://github.com/TypeStrong/ts-loader/pull/1447) - thanks @johnnyreilly

## v9.2.8

- [Bug fix: support webpack 5 in ts-loader](https://github.com/TypeStrong/ts-loader/pull/1439) [#1438] - thanks @einatbar

## v9.2.7

- [cater for change in resolveTypeReferenceDirective API in TypeScript 4.7](https://github.com/TypeStrong/ts-loader/pull/1422) [#1421] - thanks @johnny_reilly and @cspotcode for inspiration in ts-node work here: https://github.com/TypeStrong/ts-node/pull/1648

## v9.2.6

- [Docs fix for thread-loader / history](https://github.com/TypeStrong/ts-loader/pull/1377) - thanks @johnnyreilly

## v9.2.5

- [Add function to get the latest program](https://github.com/TypeStrong/ts-loader/pull/1352) - thanks @Zn4rK

## v9.2.4

- [Fix undefined configPath now falls back to default](https://github.com/TypeStrong/ts-loader/pull/1346) - thanks @johnnyreilly

## v9.2.3

- [Fix error message for invalid getCustomTransformers modules](https://github.com/TypeStrong/ts-loader/issues/1334) - thanks @blaky

## v9.2.2

- [Start consuming webpack loader types](https://github.com/TypeStrong/ts-loader/issues/1325) - thanks @johnnyreilly
- [Add webpack minimum version in peerDependencies](https://github.com/TypeStrong/ts-loader/issues/1324) - thanks @afdev82

## v9.2.1

- [Make v9 latest in npm again](https://github.com/TypeStrong/ts-loader/issues/1320) - thanks @johnnyreilly

## v9.2.0

- [Fixed impossibility to have several instances of ts-loader with different compiler options](https://github.com/TypeStrong/ts-loader/issues/1316) - thanks @timocov

## v9.1.2

- [Fix removed files handling in watch mode](https://github.com/TypeStrong/ts-loader/pull/1293) - thanks @gasnier

## v9.1.1

- [update CHANGELOG.md for 8.2.0 release](https://github.com/TypeStrong/ts-loader/pull/1291) - thanks @johnnyreilly

## v9.1.0

- [Use caches for module resolution and type reference directives when using compiler default functions](https://github.com/TypeStrong/ts-loader/pull/1287) - thanks @sheetalkamat - uses: https://github.com/microsoft/TypeScript/pull/43700

## v9.0.2

- [Remove usage of loader-utils](https://github.com/TypeStrong/ts-loader/pull/1288) - thanks @jonwallsten

## v9.0.1

- [Use correct hook for emitting additional assets during compilation](https://github.com/TypeStrong/ts-loader/pull/1286) - thanks @jonwallsten

## v9.0.0

Breaking changes:

- minimum webpack version: 5
- minimum node version: 12

Changes:

- [webpack 5 migration](https://github.com/TypeStrong/ts-loader/pull/1251) - thanks @johnnyreilly, @jonwallsten, @sokra, @appzuka, @alexander-akait

## v8.4.0

- [fix: cater for change in resolveTypeReferenceDirective API in 4.7](https://github.com/TypeStrong/ts-loader/pull/1446) - thanks @dragomirtitian
- This is a backport from v9.2.7 for webpack 4 compatibility

## v8.3.0

- [Fixed impossibility to have several instances of ts-loader with different compiler options](https://github.com/TypeStrong/ts-loader/issues/1316) - thanks @timocov
- This is a backport from v9.2.0 for webpack 4 compatibility

## v8.2.0

- [Use caches for module resolution and type reference directives when using compiler default functions](https://github.com/TypeStrong/ts-loader/pull/1287) - thanks @sheetalkamat - uses: https://github.com/microsoft/TypeScript/pull/43700
- This is a backport from v9.1.0 for webpack 4 compatibility

## v8.1.0

- [feat: remove top-level typescript import statements](https://github.com/TypeStrong/ts-loader/pull/1259) - thanks @ulivz

## v8.0.18

- [Perf: Optimize fileExists callback path](https://github.com/TypeStrong/ts-loader/issues/1266) - thanks @berickson1

## v8.0.17

- [Included correct webpack source location in emitted errors](https://github.com/TypeStrong/ts-loader/issues/1199) - thanks @lorenzodallavecchia

## v8.0.16

- [Re-Fixed missing errors in watch mode in webpack5](https://github.com/TypeStrong/ts-loader/issues/1204) - thanks @appzuka

## v8.0.15

- [Update definition files in watch mode in webpack@5](https://github.com/TypeStrong/ts-loader/pull/1249) - thanks @appzuka,@JonWallsten,@alexander-akait
- [Add afterDeclarations to getCustomTransformers in README.md](https://github.com/TypeStrong/ts-loader/pull/1248) - thanks @appzuka

## v8.0.14

- [Upgrade `chalk`, `loader-utils`, and `semver` to latest stable versions](https://github.com/TypeStrong/ts-loader/pull/1237) - thanks Avi Vahl

## v8.0.13

- [Speed up builds by adding an in-memory cache to file path lookups](https://github.com/TypeStrong/ts-loader/pull/1228) - thanks @berickson1

## v8.0.12

- [Instead of checking date, check time thats more accurate to see if something has changed](https://github.com/TypeStrong/ts-loader/pull/1217) - thanks @sheetalkamat

## v8.0.11

- [Fixed build failing in yarn v2 pnp](https://github.com/TypeStrong/ts-loader/pull/1209) - thanks @aicest

## v8.0.10

- [Fixed missing errors in watch mode in webpack5](https://github.com/TypeStrong/ts-loader/issues/1204) - thanks @appzuka

## v8.0.9

- [Fixed build failing when using thread-loader](https://github.com/TypeStrong/ts-loader/pull/1207) - thanks @valerio

## v8.0.8

- [Fixed memory leak when using multiple webpack instances](https://github.com/TypeStrong/ts-loader/pull/1205) - thanks @valerio

## v8.0.7

- [Speeds up project reference build and doesnt store the result in memory](https://github.com/TypeStrong/ts-loader/pull/1202) - thanks @sheetalkamat

## v8.0.6

- [Fixed further deprecation warning on webpack@5](https://github.com/TypeStrong/ts-loader/issues/1196) - thanks @appzuka

## v8.0.5

- [Fixed deprecation warnings on webpack@5](https://github.com/TypeStrong/ts-loader/issues/1194) - thanks @sanex3339

## v8.0.4

- [Uses existing instance if config file is same as already built solution](https://github.com/TypeStrong/ts-loader/pull/1177) - thanks @sheetalkamat

## v8.0.3

- [Fix the wrong instance caching when using `appendTsSuffixTo` and `appendTsxSuffixTo` together](https://github.com/TypeStrong/ts-loader/pull/1170) - thanks @meowtec

## v8.0.2

- [Fix 2 issues with experimentalWatchApi](https://github.com/TypeStrong/ts-loader/pull/1159) - thanks @appzuka

## v8.0.1

- [Fix webpack deprecations](https://github.com/TypeStrong/ts-loader/pull/1135) - thanks @g-plane

## v8.0.0

- [Support for symlinks in project references](https://github.com/TypeStrong/ts-loader/pull/1136) - thanks @sheetalkamat!
- `ts-loader` now supports TypeScript 3.6 and greater **BREAKING CHANGE**

## v7.0.5

- [Add a delay before starting the comparison tests to avoid failures under WSL](https://github.com/TypeStrong/ts-loader/pull/1109) - thanks @appzuka
- [Apply other loaders when updating files in watch mode](https://github.com/TypeStrong/ts-loader/pull/1115) - thanks @iorate

## v7.0.4

- [Ensure a separate webpack instance is created for different loader options](https://github.com/TypeStrong/ts-loader/pull/1104) - thanks @appzuka

## v7.0.3

- [Ensure that JSON files are included in build module resolution](https://github.com/TypeStrong/ts-loader/pull/1101) - thanks @berickson1

## v7.0.2

- [Make content hash consistent across machines](https://github.com/TypeStrong/ts-loader/pull/1085) - thanks @elyalvarado

## v7.0.1

- [fix: watch-run](https://github.com/TypeStrong/ts-loader/pull/1083) - thanks @zn4rk

## v7.0.0

- [Project reference support enhancements](https://github.com/TypeStrong/ts-loader/pull/1076) - thanks @sheetalkamat!
- Following the end of life of Node 8, `ts-loader` no longer supports Node 8 **BREAKING CHANGE**

## v6.2.2

- [Enable typescript 3.8.3 support when using `webpack.config.ts` files](https://github.com/TypeStrong/ts-loader/issues/1072) - thanks @vladimiry!

## v6.2.1

- [Output types alongside JS files, enable declaration maps](https://github.com/TypeStrong/ts-loader/pull/1026) - thanks @meyer!

## v6.2.0

- [Emitting .tsbuildinfo when using watch api](https://github.com/TypeStrong/ts-loader/pull/1017) - thanks @sheetalkamat!

## v6.1.2

- [don't emit declaration files for a declaration file](https://github.com/TypeStrong/ts-loader/pull/1015) (#1014) - thanks @gvinaccia!
- [Consume typescript apis from typescript nightly](https://github.com/TypeStrong/ts-loader/pull/1016) - thanks @sheetalkamat!

## v6.1.1

- [Fix SolutionBuilder watches](https://github.com/TypeStrong/ts-loader/pull/1003) and [related fixes](https://github.com/TypeStrong/ts-loader/pull/1011) (#998) - thanks @sheetalkamat!
- [fix: no errors reported if flagged with @ts-check](https://github.com/TypeStrong/ts-loader/pull/1008) (#1004) - thanks @reinholdk!

## v6.1.0

- [Build upstream project references with SolutionBuilder](https://github.com/TypeStrong/ts-loader/pull/935) (#851, #913) - thanks @sheetalkamat!

## v6.0.4

- [Fix issue when handling files not included in tsconfig.json](https://github.com/TypeStrong/ts-loader/issues/943) (#934) - thanks @davazp!

## v6.0.3

- [Upgrade typescript version to 3.5.2](https://github.com/TypeStrong/ts-loader/pull/954) (#954) - thanks @fa93hws

## v6.0.2

- [Set configFilePath when reading config file](https://github.com/TypeStrong/ts-loader/pull/942) (#939) - thanks @konpikwastaken!

## v6.0.1

- [Fix issue with `resolveTypeReferenceDirective` causing errors like `Cannot find name 'it'` with Jest](https://github.com/TypeStrong/ts-loader/pull/936) (#934) (#919) - thanks @andrewbranch!
- [Fix TypeScript diagnostics not being printed to console when using project references](https://github.com/TypeStrong/ts-loader/pull/937) (#932) - thanks @andrewbranch!

## v6.0.0

- [Drop support for node < 8.6 related to micromatch upgrade to 4](https://github.com/TypeStrong/ts-loader/pull/930); see: https://github.com/TypeStrong/ts-loader/issues/929
- [Update dependencies](https://github.com/TypeStrong/ts-loader/pull/928) - thanks @johnnyreilly!

## v5.4.5

- [use @types/webpack for loader typings](https://github.com/TypeStrong/ts-loader/pull/927) - thanks @LukeSheard!

## v5.4.4

- [refactor: add common appendTsTsxSuffixesIfRequired function to instance](https://github.com/TypeStrong/ts-loader/pull/924) - thanks @johnnyreilly!

## v5.4.3

- [feat: resolveTypeReferenceDirective support for yarn PnP](https://github.com/TypeStrong/ts-loader/pull/921) - thanks @johnnyreilly!
- [fix: don't include anything apart from ts-loader in publish](https://github.com/TypeStrong/ts-loader/pull/923) - thanks @johnnyreilly!

## v5.3.3

- [fix: Pass ts.Program to getCustomTransformers](https://github.com/TypeStrong/ts-loader/pull/889) (#860) - thanks @andersekdahl!

## v5.3.2

- [feat: enable experimentalFileCaching by default](https://github.com/TypeStrong/ts-loader/pull/885) (#868) - thanks @timocov!

## v5.3.1

- [fix: projectReferences with rootDir](https://github.com/TypeStrong/ts-loader/pull/871) (#868) - thanks @andrewbranch!

## v5.3.0

- [feat: Exposes a `resolveNodeModule` option](https://github.com/TypeStrong/ts-loader/pull/862) - thanks @arcanis!

## v5.2.2

- [feat: Micro-optimizations](https://github.com/TypeStrong/ts-loader/pull/855) - thanks @johnnyreilly

## v5.2.1

- [feat: Lists typescript as a peer dependency](https://github.com/TypeStrong/ts-loader/pull/841) - thanks @arcanis!

## v5.2.0

- [feat: Initial support for project references - `projectReferences`](https://github.com/TypeStrong/ts-loader/pull/817) - thanks @andrewbranch!

## v5.1.1

- [fix(getTranspilationEmit): pass the raw path to transpileModule](https://github.com/TypeStrong/ts-loader/pull/835) - thanks @Brooooooklyn

## v5.1.0

- [feat: Added cache for some FS operations while compiling - `experimentalFileCaching`](https://github.com/TypeStrong/ts-loader/pull/829) - thanks @timocov!

## v5.0.0

- [feat: Fixed issue with incorrect output path for declaration files](https://github.com/TypeStrong/ts-loader/pull/822) - thanks @JonWallsten! **BREAKING CHANGE**

## v4.5.0

- [feat: Added support for TypeScript declaration map](https://github.com/TypeStrong/ts-loader/pull/821) - thanks @JonWallsten!

## v4.4.2

- [fix(loader): new Error to webpack when errors occured in the loader function](https://github.com/TypeStrong/ts-loader/pull/792) - thanks @linxiaowu66 and @systemmetaphor!

## v4.4.1

- [fix(types): expose public interfaces from root index.d.ts](https://github.com/TypeStrong/ts-loader/pull/790) - thanks @Hotell!

## v4.4.0

- [feat: generate ambient types from implementation](https://github.com/TypeStrong/ts-loader/pull/788) - thanks @Hotell!
- [error when not using webpack 4](https://github.com/TypeStrong/ts-loader/pull/786) - thanks @johnnyreilly

## v4.3.1

- [Fix options caching when ts-loader is used in multiple rules](https://github.com/TypeStrong/ts-loader/pull/782) - thanks @yyx990803!

Please note, this bug fix requires that vue-loader users still using v14 should either upgrade to v15 or explicitly pass the same ts-loader options via v14's loaders option. [See more details here](https://github.com/TypeStrong/ts-loader/pull/782#issuecomment-394406093)

## v4.3.0

- [Fix dependency resolution when using pnpm](https://github.com/TypeStrong/ts-loader/pull/774) - thanks @xbtsw and @zkochan!
- [Add `allowTsInNodeModules` option for importing .ts files from node_modules](https://github.com/TypeStrong/ts-loader/pull/773) - thanks @aelawson!

## v4.2.0

- [Pass `context' to error formatters](https://github.com/TypeStrong/ts-loader/pull/756) - thanks @gustavderdrache!

## v4.1.0

- [Fix slow `experimentalWatchApi`](https://github.com/TypeStrong/ts-loader/pull/747) (#746) - thanks @sheetalkamat and @MLoughry!
- [feat: `getCustomTransformers` support path string for a module](https://github.com/TypeStrong/ts-loader/pull/745) - thanks @vagusX and @s-panferov (upon whose work this is based I believe)

## v4.0.1

- [Fix name collision in experimentalWatchApi code](https://github.com/TypeStrong/ts-loader/pull/737) - thanks @MLoughry!

## v4.0.0

- Support webpack 4
- Drop support for webpack 2/3 **BREAKING CHANGE** - use ts-loader 3.x if you need webpack 2/3 support
- Minimum TypeScript version is now 2.4.1 **BREAKING CHANGE**
- Deprecated option `entryFileCannotBeJs` removed' **BREAKING CHANGE**
- Start using [prettier](https://prettier.io/) for the codebase

## v3.5.0

- [Add trace for traceResolution](https://github.com/TypeStrong/ts-loader/pull/721) - thanks @onigoetz!

## v3.4.0

- [local .d.ts files now marked as changed when watch is triggered](https://github.com/TypeStrong/ts-loader/pull/698) - thanks @KnisterPeter!

## v3.3.1

- [Fixes to support watch api for compiling - lib support etc](https://github.com/TypeStrong/ts-loader/pull/715) - thanks @sheetalkamat!

## v3.3.0

- [Report diagnostics only on certain files with `reportFiles` option](https://github.com/TypeStrong/ts-loader/pull/701) - thanks @freeman!
- [Replaced option `contextAsConfigBasePath` with `context` option.](https://github.com/TypeStrong/ts-loader/pull/688/) Strictly speaking a breaking change. However, given the original option was never able to fulfil its intended purpose I've decided to treat this as just a new feature; there seems no possibility that anyone can be using `contextAsConfigBasePath` - thanks @christiantinauer!
- [Added support for the new watch api of TypeScript compiler.](https://github.com/TypeStrong/ts-loader/pull/685) nb This feature has been placed behind a new `experimentalWatchApi` option until it has been thoroughly tested. All being well it is likely to become the default behaviour for ts-loader in future - thanks @sheetalkamat!

## v3.2.0

- [Add new loader option `contextAsConfigBasePath`](https://github.com/TypeStrong/ts-loader/pull/681) - thanks @christiantinauer

## v3.1.1

- [Fix error importing buildt ts files with allowJs](https://github.com/TypeStrong/ts-loader/pull/674) (#667) - thanks @Pajn!

## v3.1.0

- [Add `onlyCompileBundledFiles` option which modifies behaviour to load only those files that are actually bundled by webpack](https://github.com/TypeStrong/ts-loader/pull/671) #267 - thanks @maier49!
- [Chore release; upgraded chalk dependency in `package.json` to 2.3, as 2.3 is another breaking changes release (from a TypeScript perspective).](https://github.com/TypeStrong/ts-loader/issues/664), see [here](https://github.com/chalk/chalk/issues/215) for context - thanks @johnnyreilly

## v3.0.5

- [Chore release; upgraded chalk dependency in `package.json` to 2.2, as 2.2 appears to be a breaking changes release.](https://github.com/TypeStrong/ts-loader/issues/664) - thanks @lmk123 for reporting

## v3.0.4

- [Chore release; upgraded chalk dependency.](https://github.com/TypeStrong/ts-loader/pull/662) - thanks @johnnyreilly

## v3.0.3

- [Fix allowJs @types resolution error](https://github.com/TypeStrong/ts-loader/pull/658) (#657, #655) - thanks @johnnyreilly and @roddypratt + @ldrick for providing minimal repro repos which allowed me to fix this long standing bug!

This fix resolves the issue for TypeScript 2.4+ (which is likely 95% of users). For those people stuck on 2.3 or below and impacted by this issue, you should be able to workaround this by setting `entryFileCannotBeJs: true` in your ts-loader options. This option should be considered deprecated as of this release. The option will likely disappear with the next major version of ts-loader which will drop support for TypeScript 2.3 and below, thus removing the need for this option.

## v3.0.0

All changes were made with this [PR](https://github.com/TypeStrong/ts-loader/pull/643) - thanks @johnnyreilly

([Published to npm as v3.0.2 due to npm publishing issues](https://github.com/TypeStrong/ts-loader/issues/654)) thanks @mattlewis92 for noticing!

- drop support for typescript < 2.0 (no-one seems to be using it and we can simplify the code) **BREAKING CHANGE**
- remove `entryFileIsJs` option; it can be inferred from whether the `allowJs` TypeScript compiler option has been set.
- move to webpack 3.0 for test harness
- drop `configFileName` support [(replaced by `configFile`)](https://github.com/TypeStrong/ts-loader/pull/607) **BREAKING CHANGE**
- add support for a custom formatter for output - drop visual studio format (this can be added back if there's clamour for it and people can supply their own formatters in the interim) **BREAKING CHANGE**
- make loglevel warn by default (stop outputting typescript version number by default). Fixes [#488](https://github.com/TypeStrong/ts-loader/issues/488)
- fix [tsc has "module" default to "es2015"when targetting es2015+, but ts-loader does not](https://github.com/TypeStrong/ts-loader/issues/570) - thanks [@Venryx](https://github.com/Venryx) for the suggestion!
- [switch to build ts-loader / run tests with yarn](https://github.com/TypeStrong/ts-loader/issues/369) because of [this](https://stackoverflow.com/questions/45022048/why-does-npm-install-rewrite-package-lock-json/45566871#45566871)
- allow controlling whether the output can contain colours

## v2.3.7

- [Start validating the options supplied to the loader](https://github.com/TypeStrong/ts-loader/pull/630) (#629) - thanks @johnnyreilly!

## v2.3.6

- [Fix kills ts-loader dependant builds issue](https://github.com/TypeStrong/ts-loader/pull/627) (#626) - thanks @Loilo!

## v2.3.5

- [Add an additional check for js files before reusing isExternalLibaryImport](https://github.com/TypeStrong/ts-loader/pull/622) (#620) - thanks @WillMartin!
- [Make TypeScript `basePath` configurable](https://github.com/TypeStrong/ts-loader/pull/621) (#618) - thanks @Loilo!
- [Fix relative configFile path](https://github.com/TypeStrong/ts-loader/pull/618) (#617) - thanks @Loilo!

## v2.3.4

- [Add `configFile` option](https://github.com/TypeStrong/ts-loader/pull/607) - thanks @Loilo!

## v2.3.3

- [fix(tsconfig): stop passing rootDir option to TypeScript compiler](https://github.com/TypeStrong/ts-loader/pull/598) (#597) - thanks @Brooooooklyn
- [Fix findConfigFile in Windows](https://github.com/TypeStrong/ts-loader/pull/605) (#604) - thanks @mengxy

## v2.3.2

- [Move to use strictNullChecks](https://github.com/TypeStrong/ts-loader/pull/589) - thanks @johnnyreilly
- [`allowJs` supports importing types from external libraries](https://github.com/TypeStrong/ts-loader/pull/590) (#586, #577) - thanks @bsouthga!

## v2.3.1

- [Fix undefined watcher in watch-run causes error](https://github.com/TypeStrong/ts-loader/pull/587) (#585) - thanks @zinserjan and @sokra!

## v2.3.0

- [add appendTsxSuffixTo option to support using tsx with Vue](https://github.com/TypeStrong/ts-loader/pull/581) - lots of discussion went into this PR. Thanks to @vhqtvn (author) and @HerringtonDarkholme, @johnnyreilly, @jbrantly, @octref, @rhyek and others for helping us land on our final implementation.
- [refactor: Use chalk instead of colors](https://github.com/TypeStrong/ts-loader/pull/579) - thanks @develar!

## v2.2.2

- [Remove default of setting isolatedModules to true when in transpileOnly mode](https://github.com/TypeStrong/ts-loader/pull/569) - thanks @johnnyreilly and @donaldpipowitch

## v2.2.1

- [Report errors in JS(X) files when CheckJS is enabled](https://github.com/TypeStrong/ts-loader/pull/564) - thanks @schmuli!
- [Cater for change to @types acquisition strategy in TypeScript 2.4.1](https://github.com/TypeStrong/ts-loader/pull/566) - thanks @johnnyreilly

## v2.2.0

- [Support custom transformers for ts](https://github.com/TypeStrong/ts-loader/pull/535) - thanks @longlho and @Igorbek!

## v2.1.0

- [Add happypack compatibility mode](https://github.com/TypeStrong/ts-loader/pull/547) - thanks @aindlq!

## v2.0.3

- [Don't include appended TS extension in webpack dependencies](https://github.com/TypeStrong/ts-loader/pull/497) - thanks again @wearymonkey!

## v2.0.2

- [Fix performance regression related to using getTimes() by tracking timestamps](https://github.com/TypeStrong/ts-loader/pull/500) - thanks @wearymonkey

## v2.0.1

- [make watch resilient to no watcher / watcher.mtimes](https://github.com/TypeStrong/ts-loader/pull/482) - thanks @bancek and @mredbishop
- [move to using loader-utils 1.0](https://github.com/TypeStrong/ts-loader/pull/475)

## v2.0.0

- [Add support for IgnoringWatchFileSystem](https://github.com/TypeStrong/ts-loader/pull/444) - thanks @herschel666
- [Use native Object.assign()](https://github.com/TypeStrong/ts-loader/pull/418) - thanks @arusakov

Breaking changes:

- ts-loader now officially only supports webpack 2. ts-loader 2.x may work with webpack 1 but it is not supported. Related to that, all continuous integration tests now run against webpack 2.
- as webpack 2 does not support node 0.12 neither does ts-loader from now. node 4 at least is required.

## v1.3.3

- [Fix bug when "extend"ing a tsconfig that specifies "allowJs"](https://github.com/TypeStrong/ts-loader/pull/415) Thanks @cspotcode
- [Minor perf optimisations](https://github.com/TypeStrong/ts-loader/pull/412)

## v1.3.2

- [Upgrade enhanced-resolve to v3](https://github.com/TypeStrong/ts-loader/pull/411)
- [Remove arrify dependency](https://github.com/TypeStrong/ts-loader/pull/410)

## v1.3.1

- [Rolled back re-exported const enums no longer break emit in watch mode as performance cost was too high](https://github.com/TypeStrong/ts-loader/pull/406) resolves #393

## v1.3.0

- [Introduce meaningful error when importing TypeScript from `node_modules`](https://github.com/TypeStrong/ts-loader/pull/399)
- [Introduce `entryFileIsJs` loader option which allows having an entry file which is js.](https://github.com/TypeStrong/ts-loader/pull/399) resolves #388 and #401 - thanks @Wykks and @pqr.

NB Previously the `entryFileIsJs` option was on by default when `allowJs` was true. Now it has to be specified directly. Strictly speaking this is a breaking change; however given this is a rarely used option which exists for what is arguably an edge case this is being added without moving to 2.0. If this breaks people then we'll never do this again; I'd be surprised if anyone is relying on this though so we're taking a chance. Related tests have been suffixed "-entryFileIsJs" in the test name.

## v1.2.2

- [Re-exported const enums no longer break emit in watch mode](https://github.com/TypeStrong/ts-loader/pull/377) [#376] - thanks @smphhh
- [typescript.sys should be compiler.sys](https://github.com/TypeStrong/ts-loader/pull/380) [#379] - thanks @johnnyreilly and @jbrantly

## v1.2.1

- [Fix TS module resolution paths on Windows - watch mode becomes faster](https://github.com/TypeStrong/ts-loader/pull/373) [#372] - thanks @smphhh

## v1.2.0

- [Crash when adding/removing files in watch-mode](https://github.com/TypeStrong/ts-loader/pull/364) [#358] - thanks @jbbr for the suggested fix
- [Provided an option to produce Visual Studio compatible error output](https://github.com/TypeStrong/ts-loader/pull/356) [#355] - thanks @gamli

## v1.1.0

- [Added support for vuejs via `appendTsSuffixTo` option](https://github.com/TypeStrong/ts-loader/pull/354) [#270] - thanks @HerringtonDarkholme

## v1.0.0

- [General refactor of ts-loader; some performance improvements](https://github.com/TypeStrong/ts-loader/pull/343) [#335] - thanks @johnnyreilly
- [Make the loader resilient to watched declaration files being removed.](https://github.com/TypeStrong/ts-loader/pull/281) - thanks @opichals

## v0.9.5

- [Improve performance for watch mode / `after-compile` plugin](https://github.com/TypeStrong/ts-loader/pull/187) - thanks @Strate

## v0.9.4

- [Make logging to stderr or stdout configurable; introduce logging levels](https://github.com/TypeStrong/ts-loader/pull/313) [#214] - thanks @ThYpHo0n
- [Fix regression that broke hot module replacement](https://github.com/TypeStrong/ts-loader/pull/322) [#321] - thanks @dopare

## v0.9.3

- [Added support for allowJs](https://github.com/TypeStrong/ts-loader/pull/320) (#316) - thanks @dschnare

## v0.9.2

- [Added support for @types](https://github.com/TypeStrong/ts-loader/pull/318) (#247) -thanks @basarat for the ideas

## v0.9.1

- [Normalize dependency graph paths - Fix broken dependencies on Windows ](https://github.com/TypeStrong/ts-loader/pull/286) - thanks @pzavolinsky
- [Fixed the declaration issue](https://github.com/TypeStrong/ts-loader/pull/307) (#214 part deux) - thanks @dizel3d

## v0.9.0

- [Made ts-loader compatible with node v6](https://github.com/TypeStrong/ts-loader/commit/a4f835345e495f45b40365f025afce72d1817996) - thanks @Blechhirn
- [Fixed the declaration issue](https://github.com/TypeStrong/ts-loader/commit/3bb0fec73a2fab47953b51d256f0f5378f236ad1) (#214) - thanks @17cupsofcoffee
- [Declarations update independent of compiler.watchFileSystem](https://github.com/TypeStrong/ts-loader/pull/167/commits/ae824b2676b226bdd0c860a787754a4ae28e339c) (#155) - thanks @opichals

Now built using TypeScript v2.0

## v0.8.2

- Elided imports are now watched (#156, #169)
- Declaration files for `.d.ts` files are now emitted (thanks @rob-bateman) (#174, #175)

## v0.8.1

- Add better error messaging when a file in tsconfig.json can not be loaded (#117, #145)
- Fix incompatibility with html-webpack-plugin (#152, #154)

## v0.8.0

- Add support for emitting declaration files when `declaration: true` is set (#48, #128)
- Fix bug with specifying `target: es6` and `module: commonjs` at the same time when using
  TS 1.7+ (#111, #132, #140).
- Fix bug with resolving dependencies which are linked using `npm link` (#134, #141)

## v0.7.2

- Fix regression with watching definition files (#109, #110)

## v0.7.1

- Fix regression with Windows that was introduced in v0.7.0 (#92)

## v0.7.0

- Fix bug with webpack resolution that could sometimes cause TypeScript to not find modules (#92, #102)
- Loader output is now written to stderr instead of stdout. (#95, #103)

## v0.6.1

- Improve initial build performance significantly for larger projects (#100)
- Fix issue with nightly (#96)

## v0.6.0

- Remove support for 1.5 and 1.6-beta. TypeScript 1.6 (stable) is the now the lowest version
  supported.
- Fix issue when using source maps and Babel in certain situations (#81)
- Fix issue with nightly (#83)

## v0.5.6

- Add ignoreDiagnostics feature
- Fix issue with node resolution and `noEmitOnError` (#71)

## v0.5.5

- Fix issue with nightly (Microsoft/TypeScript#4738)
- Add support for the NoErrorsPlugin

## v0.5.4

- Fix issue with nightly (Microsoft/TypeScript#4497)

## v0.5.3

- Utilize TypeScript's new custom module resolution logic to integrate with webpack. This essentially
  means that TypeScript will resolve files exactly the same as webpack does (supporting aliases, etc).
  See the [aliasResolution test](test/aliasResolution) for an example. Only supported in TS 1.6 and
  above.
- Rework error reporting to resolve certain edge cases with dependencies. In general errors should
  be much more consistent now in watch mode.
- Fix issue with targeting ES6 and transpile mode (#36)

## v0.5.2

- Fix issue with TypeScript nightly and new node module resolution strategy (#34)

## v0.5.1

- Tweaked error message output to include error code (#32)
- Add helpful messages around the TypeScript dependency
  - Suggest how to install TypeScript if it hasn't been installed
  - Show TypeScript version when compiling
  - Warn if TypeScript version is incompatible

## v0.5.0

- Add support for `transpileOnly` loader option. See README for more information.
- TypeScript is no longer a dependency of the loader and must be installed separately
- Loader options can now be set as a property in `webpack.config.js`
- TypeScript options can be set through the loader option `compilerOptions`
- Improved error reporting
  - Errors from all files in the TypeScript application are now reported in watch mode instead of
    from just those files that changed. This means that making a breaking change in a dependency
    will now be correctly reported as an error in the dependent file.
  - Errors with TypeScript options are now reported as webpack errors instead of logged to console
  - Error output no longer contains the filename once from webpack and again in the error message.
    Instead, the filename is only reported by webpack
  - Fixed issue with latest version of webpack where filenames could be reported twice for the same
    error in certain situations
- Using the `declaration` TypeScript option no longer results in errors
- Add support for the `newLine` TypeScript option
- Tests have been revamped to be full integration tests with nightly builds against the current stable
  and nightly TypeScript. Many new tests have been added.

## v0.4.7

- Update TypeScript dependency to 1.5 release (1.5.3)

## v0.4.6

- Improve error reporting related to tsconfig.json
  - Fix bug that reported the wrong errors
  - Errors are now reported as webpack errors instead of logged to console
- Add support for latest TypeScript nightly (#24)

## v0.4.5

- Add `silent` flag (#22)

## v0.4.4

- Add support for "noLib" compiler option (#19)
- Make errors easier to parse programmatically (#20)
  - Errors in declaration files are now added to the stats object instead of written to console
  - Errors now include `file`, `rawMessage`, and `location` properties
- Make --watch option more robust
  - Fix issue where changes to entry file were not detected
  - Fix issue where changes to typing information only did not result in a rebuild (#21)

## v0.4.3

- Fix error locations to be 1-based instead of 0-based (#18)

## v0.4.2

- Rework the way dependencies are loaded (#14)
- Fix NPM dependency on TypeScript (#15, #16)

## v0.4.1

- Fix Windows issue with paths (#14)

## v0.4.0

- TypeScript 1.5 support! (#14)
- tsconfig.json support (#2, #9)
- ES6 target support
- Remove TS-related options in favor of specifying them in tsconfig.json
- Add `configFileName` option for custom tsconfig files

## v0.3.4

- Exclude TS 1.5 as a dependency since there are breaking changes

## v0.3.3

- Add support for reporting errors in declaration files (#10)
- Add support for watch mode for declaration files (#11)
- Fix issue with extra `sourceMappingURL` in output files (#12)

## v0.3.2

- Add support for manually adding files (#6)
- Add paths to source maps (#8)

## v0.3.1

- Add support for specifying a custom TypeScript compiler

## v0.3.0

- Change how modules are resolved. Imports and declaration file references are
  now resolved through TypeScript instead of being resolved through webpack's
  `resolve` API. This fixes a number of issues and better aligns the loader to
  work as a replacement for the `tsc` command. (#3, #4, #5)

## v0.2.3

- Add noImplicitAny option (#2)

## v0.2.2

- Fix issue with source maps

## v0.2.1

- Add colors to error output

## v0.2.0

- Add new configuration options (#1)
  - target, module, sourceMap, instance
  - sourceMap default changed from `true` to `false`
- Workaround issue with TypeScript always emitting Windows-style new lines
- Add tests

## v0.1.0

- Initial version
