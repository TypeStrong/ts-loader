import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as webpack from 'webpack';

import { createColors } from './colors';
import {
  emitPendingDeclarationFiles,
  reportPendingTypeScriptDiagnostics,
} from './diagnostics';
import {
  createTypeScriptInstance,
  getTypeScriptEmit,
  getUnrequestedBlocks,
  recheckAllTransitiveDependants,
  recordProgramDiagnostics,
  restartTypeScriptApiIfDead,
} from './typeScriptApi';
import type {
  FilePath,
  InputFiles,
  LoaderOptions,
  LoaderOptionsCache,
  LogLevel,
  ResolvedFilePathCache,
  TSFile,
  TSInstance,
} from './types';
import * as loaderUtils from './loaderUtils';
import { getTSInstanceFromCache, setTSInstanceInCache } from './instance-cache';
import * as logger from './logger';
import type { RawSourceMap } from 'source-map';
import { SourceMapConsumer, SourceMapGenerator } from 'source-map';

const loaderOptionsCache: LoaderOptionsCache = {};

function loader(
  this: webpack.LoaderContext<LoaderOptions>,
  contents: string,
  inputSourceMap?: Record<string, unknown>,
) {
  // eslint-disable-next-line @typescript-eslint/no-unused-expressions
  this.cacheable && this.cacheable();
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
    const fileVersion = updateFileInCache(filePath, contents, instance);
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
      fileVersion,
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
  const existing = getTSInstanceFromCache(
    loader._compiler!,
    loaderOptions.instance,
  );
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
    version: 0,
    colors,
    loaderOptions,
    files,
    resolvedFilePathCache,
    typeScriptApiInstance: createTypeScriptInstance(
      loaderOptions,
      configFilePath,
      useCaseSensitiveFileNames,
      loader._compiler?.outputPath,
      makeInputFiles(loader._compiler?.inputFileSystem),
    ),
    pendingDiagnostics: new Map(),
    pendingDeclarationFiles: new Map(),
  };

  if (loaderUtils.isWebpack5) {
    loader.addBuildDependency(configFilePath);
  } else {
    loader.addDependency(configFilePath);
  }

  // Captured here: `loader` is short-lived, but the Compiler lives for the
  // whole watch session.
  const compiler = loader._compiler!;

  // Fires once per build/rebuild: tells the next build's first compile what
  // may be stale (see `pendingInvalidation`/`pendingChangedFiles` in types.ts).
  compiler.hooks.compile.tap('ts-loader', () => {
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
      // The watcher looks at the disk, so it reports a file that only
      // webpack's input file system holds (a virtual module) as removed. It
      // isn't, and it hasn't changed either: webpack rebuilds it if it has.
      // Which files are virtual is known from when they were compiled, so
      // webpack's file system is only asked about those: is this one still
      // there?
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
    }
  });

  // Each instance holds a live `tsgo` child process that nothing else kills,
  // leaking one per compiler otherwise. `watchClose` covers watch mode;
  // `shutdown` (webpack 5 only) covers run/close.
  const disposeTypeScriptApiInstance = () => {
    try {
      instance.typeScriptApiInstance.api.close();
    } catch {
      // close() throws if the child process is already dead; don't let that
      // crash webpack during teardown.
      log.logInfo(
        'failed to close TypeScript API child process, it may have already been closed',
      );
    }
  };
  compiler.hooks.watchClose.tap('ts-loader', disposeTypeScriptApiInstance);
  if (loaderUtils.isWebpack5) {
    compiler.hooks.shutdown.tap('ts-loader', disposeTypeScriptApiInstance);
  }

  addPostCompileHooks(loader, instance);

  setTSInstanceInCache(compiler, loaderOptions.instance, instance);
  log.logInfo(`Using ${loaderOptions.compiler} API with ${configFilePath}`);
  return instance;
}

/**
 * Diagnostics/declaration files for non-transpileOnly compiles are gathered
 * per-file but attached only once webpack finishes building every module
 * (see reportPendingTypeScriptDiagnostics/emitPendingDeclarationFiles),
 * matching classic ts-loader's afterCompile timing.
 *
 * Webpack 5 deprecated `afterCompile` reporting for `processAssets`; since
 * `compiler.hooks.compilation` only fires for compilations created *after*
 * this tap is registered, the current one (`loader._compilation`) needs
 * wiring up directly too. Webpack 4 has no `processAssets`, so it uses
 * `afterCompile` directly, which already fires once per compilation.
 */
function addPostCompileHooks(
  loader: webpack.LoaderContext<LoaderOptions>,
  instance: TSInstance,
) {
  const report = (compilation: webpack.Compilation) => {
    if (!compilation.compiler.isChild()) {
      // The recheck empties this set before it does any work.
      const changedFiles = instance.typeScriptApiInstance.changedFilesThisBuild;
      try {
        recheckAllTransitiveDependants(instance, compilation);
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
        getUnrequestedBlocks(instance, compilation),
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

  return useCaseSensitiveFileNames ? pathResolve : toFileNameLowerCase;

  function pathResolve(filePath: string): FilePath {
    let cachedPath = resolvedPathCache.get(filePath);
    if (cachedPath === undefined) {
      cachedPath = path.resolve(filePath) as FilePath;
      resolvedPathCache.set(filePath, cachedPath);
    }
    return cachedPath;
  }

  function toFileNameLowerCase(filePath: string): FilePath {
    let cachedPath = resolvedPathCache.get(filePath);
    if (cachedPath === undefined) {
      const resolvedPath = path.resolve(filePath);
      cachedPath = (
        fileNameLowerCaseRegExp.test(resolvedPath)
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

type ValidLoaderOptions = keyof LoaderOptions;
const validLoaderOptions: ValidLoaderOptions[] = [
  'silent',
  'logLevel',
  'logInfoToStdOut',
  'instance',
  'compiler',
  'configFile',
  'context',
  'compilerOptions',
  'transpileOnly',
  'ignoreDiagnostics',
  'errorFormatter',
  'colors',
  'appendTsSuffixTo',
  'appendTsxSuffixTo',
  'getCustomTransformers',
  'reportFiles',
  'allowTsInNodeModules',
  'projectReferences',
  // Accepted for backwards compatibility but inert: they aren't passed on to
  // the TypeScript 7 API. See test/execution-tests/resolveModuleName.
  'resolveModuleName',
  'resolveTypeReferenceDirective',
  'useCaseSensitiveFileNames',
];

function validateLoaderOptions(loaderOptions: LoaderOptions) {
  const loaderOptionKeys = Object.keys(loaderOptions);
  for (let i = 0; i < loaderOptionKeys.length; i++) {
    const option = loaderOptionKeys[i];
    const isUnexpectedOption =
      (validLoaderOptions as string[]).indexOf(option) === -1;
    if (isUnexpectedOption) {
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

  const instanceName =
    loaderOptions.instance || 'default_' + getOptionsHash(loaderOptions);

  if (!loaderOptionsCache.hasOwnProperty(instanceName)) {
    loaderOptionsCache[instanceName] = new WeakMap();
  }

  const cache = loaderOptionsCache[instanceName];

  if (cache.has(loaderOptions)) {
    return cache.get(loaderOptions) as LoaderOptions;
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
  options.instance = instanceName;
  options.configFile = options.configFile || 'tsconfig.json';

  cache.set(loaderOptions, options);

  return options;
}

function updateFileInCache(
  filePath: string,
  contents: string,
  instance: TSInstance,
) {
  const resolvedPath = instance.resolvedFilePathCache(filePath);
  let file: TSFile | undefined = instance.files.get(resolvedPath);

  if (file === undefined) {
    file = { fileName: filePath, version: 0 };
    instance.files.set(resolvedPath, file);
    instance.version++;
  }

  if (file.text !== contents) {
    file.version++;
    file.text = contents;
    instance.version++;
  }

  return file.version;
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
  if (patterns.length > 0) {
    for (const regexp of patterns) {
      if (filePath.match(regexp) !== null) {
        return filePath + suffix;
      }
    }
  }

  return undefined;
}

function arrify<T>(value: T | T[] | undefined) {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function makeSourceMapAndFinish(
  sourceMapText: string | undefined,
  outputText: string | undefined,
  filePath: string,
  contents: string,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  fileVersion: number,
  callback: ReturnType<webpack.LoaderContext<LoaderOptions>['async']>,
  allowTsInNodeModules: boolean,
  inputSourceMap?: Record<string, unknown>,
) {
  if (outputText === null || outputText === undefined) {
    setModuleMeta(loaderContext, fileVersion);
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

  setModuleMeta(loaderContext, fileVersion);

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

function setModuleMeta(
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  fileVersion: number,
) {
  if (loaderContext._module?.buildMeta !== undefined) {
    loaderContext._module.buildMeta.tsLoaderFileVersion = fileVersion;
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

function mapToInputSourceMap(
  sourceMap: RawSourceMap,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  inputSourceMap: RawSourceMap,
): Promise<RawSourceMap> {
  return new Promise<RawSourceMap>((resolve, reject) => {
    const inMap: RawSourceMap = {
      file: loaderContext.remainingRequest,
      mappings: inputSourceMap.mappings,
      names: inputSourceMap.names,
      sources: inputSourceMap.sources,
      sourceRoot: inputSourceMap.sourceRoot,
      sourcesContent: inputSourceMap.sourcesContent,
      version: inputSourceMap.version,
    };
    Promise.all([
      new SourceMapConsumer(inMap),
      new SourceMapConsumer(sourceMap),
    ])
      .then(sourceMapConsumers => {
        try {
          const generator = SourceMapGenerator.fromSourceMap(
            sourceMapConsumers[1],
          );
          generator.applySourceMap(sourceMapConsumers[0]);
          const mappedSourceMap = generator.toJSON();

          sourceMapConsumers.forEach(sourceMapConsumer =>
            sourceMapConsumer.destroy(),
          );
          resolve(mappedSourceMap);
        } catch (e) {
          sourceMapConsumers.forEach(sourceMapConsumer =>
            sourceMapConsumer.destroy(),
          );
          reject(e);
        }
      })
      .catch(reject);
  });
}

export = loader;

// eslint-disable-next-line @typescript-eslint/no-namespace
namespace loader {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  export interface Options extends LoaderOptions {}
}
