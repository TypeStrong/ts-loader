import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as webpack from 'webpack';

import { createColors } from './colors';
import {
  determineModulesByFile,
  emitPendingDeclarationFiles,
  makeReportFilesMatcher,
  reportPendingTypeScriptDiagnostics,
} from './diagnostics';
import type { ModulesByFile } from './diagnostics';
import {
  closeTypeScriptApiWithCompiler,
  createTypeScriptInstance,
  getTypeScriptEmit,
  forgetRemovedBlocks,
  isKnownProjectFile,
  recheckAllTransitiveDependants,
  recordProgramDiagnostics,
  reopenTypeScriptApiClosedWithCompiler,
  restartTypeScriptApiIfDead,
} from './typeScriptApi';
import type {
  FilePath,
  InputFiles,
  LoaderOptions,
  LogLevel,
  ResolvedFilePathCache,
  TSInstance,
} from './types';
import * as loaderUtils from './loaderUtils';
import { getTSInstanceFromCache, setTSInstanceInCache } from './instance-cache';
import * as logger from './logger';
import type { RawSourceMap } from 'source-map';
import { SourceMapConsumer, SourceMapGenerator } from 'source-map';

/** The options webpack hands the loader -> the same with defaults applied. */
const loaderOptionsCache = new WeakMap<LoaderOptions, LoaderOptions>();

function loader(
  this: webpack.LoaderContext<LoaderOptions>,
  contents: string,
  inputSourceMap?: Record<string, unknown>,
) {
  const callback = this.async();
  const configParseErrorMessage = successLoader(
    this,
    contents,
    inputSourceMap,
    callback,
  );
  if (configParseErrorMessage !== undefined) {
    // Reconstructed here, in `loader`'s own frame, so the stack trace
    // matches classic ts-loader's single `at Object.loader (...)` frame.
    callback(new Error(configParseErrorMessage));
  }
}

function successLoader(
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  contents: string,
  inputSourceMap: Record<string, unknown> | undefined,
  callback: ReturnType<webpack.LoaderContext<LoaderOptions>['async']>,
): string | undefined {
  try {
    const options = getLoaderOptions(loaderContext);
    const instance = getTypeScriptInstance(options, loaderContext);
    // Kept with the module in webpack's persistent cache - see
    // isRestoredModuleOfInstance.
    if (loaderContext._module?.buildInfo !== undefined) {
      loaderContext._module.buildInfo.tsLoaderInstance = options.instance;
    }
    const rawFilePath = path.normalize(loaderContext.resourcePath);
    const filePath = appendSuffixesIfRequired(rawFilePath, options);
    updateFileInCache(filePath, contents, instance);
    const { outputText, sourceMapText, configParseErrorMessage } =
      getTypeScriptEmitRestartingDeadApi(
        filePath,
        contents,
        instance,
        loaderContext,
      );

    if (configParseErrorMessage !== undefined) {
      return configParseErrorMessage;
    }

    makeSourceMapAndFinish(
      sourceMapText,
      outputText,
      filePath,
      contents,
      loaderContext,
      callback,
      options.allowTsInNodeModules,
      inputSourceMap,
    );
  } catch (error) {
    callback(error instanceof Error ? error : new Error(String(error)));
  }
  return undefined;
}

/**
 * Without this, a `tsgo` process that died (crashed, or was killed) would
 * fail every build for the rest of a watch session.
 */
function getTypeScriptEmitRestartingDeadApi(
  filePath: string,
  contents: string,
  instance: TSInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
) {
  try {
    return getTypeScriptEmit(filePath, contents, instance, loaderContext);
  } catch (error) {
    if (!restartTypeScriptApiIfDead(instance)) {
      throw error;
    }
    loaderContext.emitWarning(
      withCause(
        new Error(
          'The TypeScript compiler process stopped unexpectedly and was restarted.',
        ),
        error,
      ),
    );
    // If the file itself is what kills the compiler, this throws again.
    return getTypeScriptEmit(filePath, contents, instance, loaderContext);
  }
}

/**
 * Puts the underlying error where webpack shows it as the error's details
 * (`stats.errorDetails`), keeping TypeScript-internal text out of the message.
 */
function withCause(error: Error, cause: unknown) {
  error.stack = `${error.message}\n${
    cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)
  }`;
  return error;
}

function getTypeScriptInstance(
  loaderOptions: LoaderOptions,
  loader: webpack.LoaderContext<LoaderOptions>,
) {
  // `loader` is short-lived, but the Compiler lives for the whole watch
  // session.
  const compiler = loader._compiler!;
  const existing = getTSInstanceFromCache(compiler, loaderOptions.instance);
  if (existing) {
    return existing;
  }

  const colors = createColors(loaderOptions.colors);
  const log = logger.makeLogger({
    logLevel: loaderOptions.logLevel,
    logInfoToStdOut: loaderOptions.logInfoToStdOut,
    silent: loaderOptions.silent,
    colors,
  });
  const configFilePath = resolveConfigFilePath(
    path.dirname(loader.resourcePath),
    loaderOptions.configFile,
  );

  if (!configFilePath) {
    throw new Error(
      `Could not find TypeScript config file '${loaderOptions.configFile}' from '${loader.resourcePath}'.`,
    );
  }

  const files: TSInstance['files'] = new Map();
  const useCaseSensitiveFileNames =
    loaderOptions.useCaseSensitiveFileNames ??
    isFileSystemCaseSensitive(configFilePath);
  const resolvedFilePathCache = createResolvedFilePathCache(
    useCaseSensitiveFileNames,
  );

  const instance: TSInstance = {
    colors,
    loaderOptions,
    matchesReportFiles: makeReportFilesMatcher(
      loaderOptions.reportFiles,
      compiler.context,
    ),
    files,
    resolvedFilePathCache,
    typeScriptApiInstance: createTypeScriptInstance(
      loaderOptions,
      configFilePath,
      useCaseSensitiveFileNames,
      resolvedFilePathCache,
      compiler.outputPath,
      makeInputFiles(compiler.inputFileSystem),
    ),
    pendingDiagnostics: new Map(),
    pendingDeclarationFiles: new Map(),
  };

  if (loaderOptions.projectReferences) {
    loader.emitWarning(
      new Error(
        'The "projectReferences" option has no effect in ts-loader 10 and can be removed. Project references in tsconfig.json are followed without it, and referenced projects are not built to disk.',
      ),
    );
  }

  loaderUtils.addConfigDependency(loader, configFilePath);

  // Fires once per build/rebuild: tells the next build's first compile what
  // may be stale (see `pendingInvalidation`/`pendingChangedFiles` in types.ts).
  compiler.hooks.compile.tap('ts-loader', () => {
    reopenTypeScriptApiClosedWithCompiler(instance);
    instance.typeScriptApiInstance.overriddenConfig = undefined;
    // `modifiedFiles`/`removedFiles` are undefined on the first build and on
    // webpack 4 - only then is a full rescan needed.
    if (
      loaderUtils.isWebpack5 &&
      (compiler.modifiedFiles !== undefined ||
        compiler.removedFiles !== undefined)
    ) {
      // Merged into, not replacing, anything still unconsumed: a rebuild
      // that compiles nothing through ts-loader (e.g. one that only deletes
      // a file) never reaches updateSnapshot, and its changes would
      // otherwise never reach the API. A file's latest change wins.
      const typeScriptInstance = instance.typeScriptApiInstance;
      const modifiedFileNames = [...(compiler.modifiedFiles ?? [])];
      for (const fileName of [
        ...modifiedFileNames,
        ...(compiler.removedFiles ?? []),
      ]) {
        const filePath = instance.resolvedFilePathCache(fileName);
        typeScriptInstance.filesSeenOnDisk.delete(filePath);
        typeScriptInstance.dependencyVersionTags.delete(filePath);
      }
      // The watcher looks at the disk, so it reports a file that only
      // webpack's input file system holds (a virtual module) as removed. It
      // isn't, and it hasn't changed either: webpack rebuilds it if it has.
      // Only files known to be virtual from their compile are asked about.
      const removedFileNames = [...(compiler.removedFiles ?? [])].filter(
        fileName => {
          const { virtualResourcePaths, inputFiles } = typeScriptInstance;
          const resourceKey = instance.resolvedFilePathCache(fileName);
          if (!virtualResourcePaths.has(resourceKey)) {
            return true;
          }
          if (inputFiles.isFileNow(fileName) !== false) {
            return false;
          }
          virtualResourcePaths.delete(resourceKey);
          return true;
        },
      );
      const changedFiles = new Set([
        ...(typeScriptInstance.pendingChangedFiles ?? []),
        ...modifiedFileNames,
      ]);
      const removedFiles = new Set([
        ...(typeScriptInstance.pendingRemovedFiles ?? []),
        ...removedFileNames,
      ]);
      modifiedFileNames.forEach(fileName => removedFiles.delete(fileName));
      removedFileNames.forEach(fileName => changedFiles.delete(fileName));
      const { removedWatchedFiles } = typeScriptInstance;
      removedFileNames.forEach(fileName => {
        if (isKnownProjectFile(typeScriptInstance, fileName)) {
          removedWatchedFiles.add(fileName);
        }
      });
      modifiedFileNames.forEach(fileName =>
        removedWatchedFiles.delete(fileName),
      );
      typeScriptInstance.pendingChangedFiles = changedFiles;
      typeScriptInstance.pendingRemovedFiles = removedFiles;
      // Left `undefined` if a full recheck is still owed from an earlier build.
      if (typeScriptInstance.watcherChangedFiles) {
        for (const fileName of [...modifiedFileNames, ...removedFileNames]) {
          typeScriptInstance.watcherChangedFiles.add(fileName);
        }
      }
    } else {
      instance.typeScriptApiInstance.pendingInvalidation = true;
      instance.typeScriptApiInstance.watcherChangedFiles = undefined;
      instance.typeScriptApiInstance.filesSeenOnDisk.clear();
      instance.typeScriptApiInstance.dependencyVersionTags.clear();
    }
  });

  // Each instance holds a live `tsgo` child process that nothing else kills,
  // leaking one per compiler otherwise. `watchClose` covers watch mode;
  // `shutdown` (webpack 5 only) covers run/close.
  function disposeTypeScriptApiInstance() {
    if (!closeTypeScriptApiWithCompiler(instance.typeScriptApiInstance)) {
      log.logInfo(
        'failed to close TypeScript API child process, it may have already been closed',
      );
    }
  }
  if (compiler.isChild()) {
    // webpack never closes a child compiler, and a plugin can make a new one
    // for every build. Nothing asks for its process once its compilation is
    // done; if it compiles again, the `compile` hook starts another.
    compiler.hooks.afterCompile.tap('ts-loader', disposeTypeScriptApiInstance);
  } else {
    compiler.hooks.watchClose.tap('ts-loader', disposeTypeScriptApiInstance);
    if (loaderUtils.isWebpack5) {
      compiler.hooks.shutdown.tap('ts-loader', disposeTypeScriptApiInstance);
    }
  }

  addPostCompileHooks(loader, instance);

  setTSInstanceInCache(compiler, loaderOptions.instance, instance);
  log.logInfo(`Using ${loaderOptions.compiler} API with ${configFilePath}`);
  return instance;
}

/**
 * Diagnostics and declaration files are gathered per file but only attached
 * once webpack has built every module, matching classic ts-loader's
 * afterCompile timing.
 *
 * Webpack 5 wants this done in `processAssets`. `compiler.hooks.compilation`
 * only fires for compilations created after it is tapped, so the current one
 * (`loader._compilation`) is wired up directly too. Webpack 4 has no
 * `processAssets`, and uses `afterCompile`.
 */
function addPostCompileHooks(
  loader: webpack.LoaderContext<LoaderOptions>,
  instance: TSInstance,
) {
  const report = (compilation: webpack.Compilation) => {
    if (!compilation.compiler.isChild()) {
      // The recheck empties this set before it does any work.
      const changedFiles = instance.typeScriptApiInstance.changedFilesThisBuild;
      let modulesByFile: ModulesByFile | undefined;
      const getModulesByFile = () =>
        (modulesByFile ??= determineModulesByFile(compilation, instance));
      // Before the recheck, which tells TypeScript of it.
      forgetRemovedBlocks(instance, compilation);
      try {
        recheckAllTransitiveDependants(instance, compilation, getModulesByFile);
        recordProgramDiagnostics(instance, compilation);
      } catch (error) {
        if (!restartTypeScriptApiIfDead(instance)) {
          throw error;
        }
        // Still owed: webpack won't rebuild these files' dependants itself,
        // so the next build's recheck has to cover them.
        instance.typeScriptApiInstance.changedFilesThisBuild = changedFiles;
        // A plain Error: webpack 4 has no WebpackError.
        compilation.errors.push(
          withCause(
            new Error(
              "ts-loader: the TypeScript compiler process stopped unexpectedly during type checking and was restarted, so this build's type errors may be incomplete.",
            ),
            error,
          ) as webpack.WebpackError,
        );
      }
      reportPendingTypeScriptDiagnostics(
        instance,
        compilation,
        getModulesByFile,
      );
      emitPendingDeclarationFiles(instance, compilation);
    }
  };

  if (loaderUtils.isWebpack5) {
    const attachToCompilation = (compilation: webpack.Compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'ts-loader',
          stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
        },
        () => report(compilation),
      );
    };

    attachToCompilation(loader._compilation!);
    loader._compiler!.hooks.compilation.tap('ts-loader', attachToCompilation);
  } else {
    loader._compiler!.hooks.afterCompile.tapAsync(
      'ts-loader',
      (compilation, callback) => {
        report(compilation);
        callback();
      },
    );
  }
}

interface SyncFileSystem {
  statSync: (fileName: string) => { isFile(): boolean };
  purge?: (fileName: string) => void;
}

function makeInputFiles(inputFileSystem: unknown): InputFiles {
  const candidate = inputFileSystem as Partial<SyncFileSystem> | null;
  const fileSystem: SyncFileSystem =
    typeof candidate?.statSync === 'function'
      ? (candidate as SyncFileSystem)
      : fs;
  function isFile(fileName: string) {
    try {
      return fileSystem.statSync(fileName).isFile();
    } catch (error) {
      // A file system that isn't Node's may give no code at all for a file
      // it doesn't have. Any other code (EACCES, EBUSY, ...) says nothing
      // about whether the file is there.
      const code = (error as { code?: unknown } | null)?.code;
      return code === undefined || code === 'ENOENT' || code === 'ENOTDIR'
        ? false
        : undefined;
    }
  }
  return {
    isFile,
    isFileNow(fileName) {
      // webpack has purged what its watcher reported before a build starts,
      // so the answer is fresh. No purge unless it is needed: a plugin may
      // replace `purge` with one that empties the whole cache.
      const result = isFile(fileName);
      if (result !== true) {
        fileSystem.purge?.(fileName);
      }
      return result;
    },
  };
}

/**
 * Whether the volume `existingFilePath` lives on is case-sensitive - the same
 * probe `tsc` uses: if the file is also found under a case-swapped name, case
 * doesn't matter there.
 */
function isFileSystemCaseSensitive(existingFilePath: string): boolean {
  if (process.platform === 'win32') {
    return false;
  }
  const swappedCaseFileName = path
    .basename(existingFilePath)
    .replace(/\w/g, ch => {
      const upper = ch.toUpperCase();
      return ch === upper ? ch.toLowerCase() : upper;
    });
  return !fs.existsSync(
    path.join(path.dirname(existingFilePath), swappedCaseFileName),
  );
}

function createResolvedFilePathCache(
  useCaseSensitiveFileNames: boolean,
): ResolvedFilePathCache {
  const resolvedPathCache = new Map<string, FilePath>();
  const fileNameLowerCaseRegExp = /[^\u0130\u0131\u00DFa-z0-9\\/:\-_. ]+/g;

  return resolveFilePath;

  function resolveFilePath(filePath: string): FilePath {
    let cachedPath = resolvedPathCache.get(filePath);
    if (cachedPath === undefined) {
      const resolvedPath = path.resolve(filePath);
      cachedPath = (
        !useCaseSensitiveFileNames && fileNameLowerCaseRegExp.test(resolvedPath)
          ? resolvedPath.replace(fileNameLowerCaseRegExp, ch =>
              ch.toLowerCase(),
            )
          : resolvedPath
      ) as FilePath;
      resolvedPathCache.set(filePath, cachedPath);
    }
    return cachedPath;
  }
}

function resolveConfigFilePath(requestDirPath: string, configFile: string) {
  if (path.isAbsolute(configFile)) {
    return fs.existsSync(configFile) ? configFile : undefined;
  }

  if (configFile.match(/^\.\.?(\/|\\)/) !== null) {
    const resolvedPath = path.resolve(requestDirPath, configFile);
    return fs.existsSync(resolvedPath) ? resolvedPath : undefined;
  }

  while (true) {
    const fileName = path.join(requestDirPath, configFile);
    if (fs.existsSync(fileName)) {
      return fileName;
    }
    const parentPath = path.dirname(requestDirPath);
    if (parentPath === requestDirPath) {
      return undefined;
    }
    requestDirPath = parentPath;
  }
}

/**
 * In the order the error below lists them. An object, so that the compiler
 * rejects it when an option is added to `LoaderOptions` and not here.
 */
const validLoaderOptions = Object.keys({
  silent: true,
  logLevel: true,
  logInfoToStdOut: true,
  instance: true,
  compiler: true,
  configFile: true,
  context: true,
  compilerOptions: true,
  transpileOnly: true,
  ignoreDiagnostics: true,
  errorFormatter: true,
  colors: true,
  appendTsSuffixTo: true,
  appendTsxSuffixTo: true,
  reportFiles: true,
  allowTsInNodeModules: true,
  projectReferences: true,
  useCaseSensitiveFileNames: true,
} satisfies Record<keyof LoaderOptions, true>);

function validateLoaderOptions(loaderOptions: LoaderOptions) {
  for (const option of Object.keys(loaderOptions)) {
    if (!validLoaderOptions.includes(option)) {
      throw new Error(`ts-loader was supplied with an unexpected loader option: ${option}

Please take a look at the options you are supplying; the following are valid options:
${validLoaderOptions.join(' / ')}
`);
    }
  }

  if (
    loaderOptions.context !== undefined &&
    !path.isAbsolute(loaderOptions.context)
  ) {
    throw new Error(
      `Option 'context' has to be an absolute path. Given '${loaderOptions.context}'.`,
    );
  }
}

function getOptionsHash(loaderOptions: LoaderOptions) {
  const hash = crypto.createHash('sha256');
  Object.keys(loaderOptions).forEach(key => {
    const value = loaderOptions[key as keyof LoaderOptions];
    if (value !== undefined) {
      const valueString =
        typeof value === 'function' ? value.toString() : JSON.stringify(value);
      hash.update(key + valueString);
    }
  });
  return hash.digest('hex').substring(0, 16);
}

function getLoaderOptions(loaderContext: webpack.LoaderContext<LoaderOptions>) {
  const loaderOptions = loaderUtils.getOptions(loaderContext);

  const cached = loaderOptionsCache.get(loaderOptions);
  if (cached !== undefined) {
    return cached;
  }

  validateLoaderOptions(loaderOptions);

  const hasForkTsCheckerWebpackPlugin =
    loaderContext._compiler?.options.plugins?.some(
      plugin =>
        plugin !== null &&
        typeof plugin === 'object' &&
        plugin.constructor?.name === 'ForkTsCheckerWebpackPlugin',
    ) ?? false;

  const options = Object.assign(
    {},
    {
      silent: false,
      logLevel: 'WARN' as keyof typeof LogLevel,
      logInfoToStdOut: false,
      compiler: 'typescript',
      transpileOnly: hasForkTsCheckerWebpackPlugin,
      appendTsSuffixTo: [],
      appendTsxSuffixTo: [],
      colors: true,
      reportFiles: [],
      allowTsInNodeModules: false,
      ignoreDiagnostics: [] as number[],
    } satisfies Partial<LoaderOptions>,
    loaderOptions,
  );

  options.ignoreDiagnostics = arrify(options.ignoreDiagnostics).map(Number);
  options.logLevel = options.logLevel.toUpperCase() as keyof typeof LogLevel;
  options.instance =
    loaderOptions.instance || 'default_' + getOptionsHash(loaderOptions);
  options.configFile = options.configFile || 'tsconfig.json';

  loaderOptionsCache.set(loaderOptions, options);

  return options;
}

function updateFileInCache(
  filePath: string,
  contents: string,
  instance: TSInstance,
) {
  const resolvedPath = instance.resolvedFilePathCache(filePath);
  const file = instance.files.get(resolvedPath);

  if (file === undefined) {
    instance.files.set(resolvedPath, { text: contents });
  } else {
    file.text = contents;
  }
}

function appendSuffixesIfRequired(filePath: string, options: LoaderOptions) {
  return (
    appendSuffixIfMatch(options.appendTsSuffixTo, filePath, '.ts') ||
    appendSuffixIfMatch(options.appendTsxSuffixTo, filePath, '.tsx') ||
    filePath
  );
}

function appendSuffixIfMatch(
  patterns: (RegExp | string)[],
  filePath: string,
  suffix: string,
) {
  for (const regexp of patterns) {
    if (filePath.match(regexp) !== null) {
      return filePath + suffix;
    }
  }

  return undefined;
}

function arrify<T>(value: T | T[] | undefined) {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

/**
 * A function of its own, under this name, because the name is a frame of
 * the stack trace users see for the error below, as it was in classic
 * ts-loader (see the nodeModulesMeaningfulErrorWhenImportingTs test).
 */
function makeSourceMapAndFinish(
  sourceMapText: string | undefined,
  outputText: string | undefined,
  filePath: string,
  contents: string,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  callback: ReturnType<webpack.LoaderContext<LoaderOptions>['async']>,
  allowTsInNodeModules: boolean,
  inputSourceMap?: Record<string, unknown>,
) {
  setModuleMeta(loaderContext, contents);

  if (outputText === null || outputText === undefined) {
    // Most commonly a node_modules file: the API skips emit for external
    // library files.
    const additionalGuidance =
      !allowTsInNodeModules && filePath.indexOf('node_modules') !== -1
        ? ' By default, ts-loader will not compile .ts files in node_modules.\n' +
          'You should not need to recompile .ts files there, but if you really want to, use the allowTsInNodeModules option.\n' +
          'See: https://github.com/Microsoft/TypeScript/issues/12358'
        : '';
    callback(
      new Error(
        `TypeScript emitted no output for ${filePath}.${additionalGuidance}`,
      ),
      outputText,
      undefined,
    );
    return;
  }

  const { sourceMap, output } = makeSourceMap(
    sourceMapText,
    outputText,
    filePath,
    contents,
    loaderContext,
  );

  if (sourceMap === undefined || !inputSourceMap) {
    callback(null, output, sourceMap);
    return;
  }

  mapToInputSourceMap(
    sourceMap,
    loaderContext,
    inputSourceMap as unknown as RawSourceMap,
  )
    .then(mappedSourceMap => {
      callback(null, output, mappedSourceMap);
    })
    .catch((e: Error) => {
      callback(e);
    });
}

/**
 * webpack hashes this with the module, so a change to the file's text
 * changes the hash even where the JavaScript emitted for it is the same.
 * Made from the text alone: a count of the texts this process has seen
 * would be kept in webpack's persistent cache, and give a build that takes
 * the module from there other output names than one that compiles it.
 */
function setModuleMeta(
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  contents: string,
) {
  if (loaderContext._module?.buildMeta !== undefined) {
    loaderContext._module.buildMeta.tsLoaderFileVersion =
      loaderUtils.toContentVersionTag(contents);
  }
}

function makeSourceMap(
  sourceMapText: string | undefined,
  outputText: string,
  filePath: string,
  contents: string,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
) {
  if (sourceMapText === undefined) {
    return { output: outputText, sourceMap: undefined };
  }

  return {
    output: outputText.replace(/^\/\/# sourceMappingURL=[^\r\n]*/gm, ''),
    sourceMap: Object.assign(JSON.parse(sourceMapText), {
      sources: [loaderContext.remainingRequest],
      file: filePath,
      sourcesContent: [contents],
    }),
  };
}

async function mapToInputSourceMap(
  sourceMap: RawSourceMap,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  inputSourceMap: RawSourceMap,
): Promise<RawSourceMap> {
  const inMap: RawSourceMap = {
    file: loaderContext.remainingRequest,
    mappings: inputSourceMap.mappings,
    names: inputSourceMap.names,
    sources: inputSourceMap.sources,
    sourceRoot: inputSourceMap.sourceRoot,
    sourcesContent: inputSourceMap.sourcesContent,
    version: inputSourceMap.version,
  };
  const [inputConsumer, outputConsumer] = await Promise.all([
    new SourceMapConsumer(inMap),
    new SourceMapConsumer(sourceMap),
  ]);
  try {
    const generator = SourceMapGenerator.fromSourceMap(outputConsumer);
    generator.applySourceMap(inputConsumer);
    return generator.toJSON();
  } finally {
    inputConsumer.destroy();
    outputConsumer.destroy();
  }
}

export = loader;

// eslint-disable-next-line @typescript-eslint/no-namespace
namespace loader {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  export interface Options extends LoaderOptions {}
}
