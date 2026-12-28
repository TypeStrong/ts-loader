import { EOL } from 'os';
import * as path from 'path';
import picomatch from 'picomatch';
import type * as webpack from 'webpack';
import type { Diagnostic } from 'typescript/sync';

import type { Colors } from './colors';
import type {
  ErrorInfo,
  FileLocation,
  FilePath,
  LoaderOptions,
  PendingDeclarationFile,
  PendingTypeScriptDiagnostics,
  Severity,
  TSInstance,
} from './types';
import {
  addErrorToModule,
  createAsset,
  emitAsset,
  getModuleErrors,
  getOrCreate,
  isWebpack5,
  makeError,
  parseResource,
  setModuleErrors,
  toAssetPath,
  toForwardSlashPath,
  tsLoaderSource,
  wasModuleBuilt,
} from './loaderUtils';

/** Indexed by TypeScript's DiagnosticCategory: Warning, Error, Suggestion, Message */
const diagnosticCategoryNames = [
  'warning',
  'error',
  'suggestion',
  'message',
] as const;

function reportTypeScriptErrors(
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  errors: readonly webpack.WebpackError[],
) {
  const module = loaderContext._module;

  errors.forEach(error => {
    if (module) {
      addErrorToModule(module, error);
    } else {
      loaderContext.emitError(error);
    }
  });
}

export function reportLoaderErrors(
  instance: TSInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  diagnostics: readonly Diagnostic[],
  names: ErrorFileNames,
) {
  reportTypeScriptErrors(
    loaderContext,
    buildTypeScriptErrors(
      instance,
      diagnostics,
      loaderContext.context,
      loaderContext._module,
      names,
    ),
  );
}

/**
 * `pendingDiagnostics` is never cleared: an entry is replaced when its file
 * is checked again, so errors are reported on every build until fixed.
 */
export function reportPendingTypeScriptDiagnostics(
  instance: TSInstance,
  compilation: webpack.Compilation,
  getModulesByFile: () => ModulesByFile,
) {
  if (instance.pendingDiagnostics.size === 0) {
    return;
  }

  const modulesByFile = getModulesByFile();

  // transpileOnly reports a file's errors on its module straight away, and
  // only the config's errors arrive here; there is nothing to replace.
  if (!instance.loaderOptions.transpileOnly) {
    removeCompilationTSLoaderErrors(compilation, instance);
  }

  // What each module webpack didn't build held before - see
  // storeChangedModules.
  const errorsBefore = new Map<webpack.Module, string[]>();

  for (const [filePath, pending] of instance.pendingDiagnostics) {
    const declarationErrors =
      instance.pendingDeclarationFiles.get(filePath)?.errors ?? [];
    const errors =
      declarationErrors.length === 0
        ? pending.errors
        : [...pending.errors, ...declarationErrors];
    const moduleKey = getPendingModuleKey(instance, pending);
    const associatedModules = modulesByFile.get(moduleKey);

    if (associatedModules === undefined) {
      // A project file that webpack doesn't bundle. Not a file compiled under
      // a name ts-loader made up, whose module has left the build: the errors
      // are kept, since webpack can bring the module back from its cache.
      if (moduleKey === filePath) {
        compilation.errors.push(...errors);
      }
      continue;
    }

    for (const module of associatedModules) {
      if (!wasModuleBuilt(compilation, module) && !errorsBefore.has(module)) {
        errorsBefore.set(
          module,
          getTSLoaderErrorKeys(module, instance.loaderOptions),
        );
      }
      // Also with no errors to report: the module may hold ones since fixed.
      removeModuleTSLoaderErrors(module, instance.loaderOptions);
    }

    const errorModule = getErrorModule(
      associatedModules,
      instance.loaderOptions,
    );
    if (errorModule !== undefined) {
      errors.forEach(error => {
        // Checked again while its module was out of the build, it had none.
        error.module ??= errorModule;
        addErrorToModule(errorModule, error);
      });
    }

    compilation.errors.push(...errors);
  }

  for (const [module, keys] of errorsBefore) {
    const keysNow = getTSLoaderErrorKeys(module, instance.loaderOptions);
    if (
      keysNow.length !== keys.length ||
      keysNow.some((key, index) => key !== keys[index])
    ) {
      noteChangedModule(compilation, module);
    }
  }

  updateConcatenatedModuleErrors(compilation, instance.loaderOptions);
}

/**
 * A concatenated module has the errors its modules had when webpack made
 * it, which is before ts-loader reports. webpack's stats count them
 * (`[1 error]`), so they are made to follow.
 */
function updateConcatenatedModuleErrors(
  compilation: webpack.Compilation,
  loaderOptions: LoaderOptions,
) {
  if (!isWebpack5) {
    return;
  }
  compilation.modules.forEach(module => {
    const { modules } = module as Partial<ConcatenatedModule>;
    if (modules === undefined) {
      return;
    }
    removeModuleTSLoaderErrors(module, loaderOptions);
    for (const concatenated of modules) {
      for (const error of getModuleErrors(concatenated)) {
        if (isTSLoaderModuleError(error, loaderOptions)) {
          addErrorToModule(module, error);
        }
      }
    }
  });
}

/**
 * The modules whose errors or declaration files ts-loader changed in a
 * compilation that didn't build them: the end-of-build check found others for
 * a file than the ones webpack restored with its module.
 */
const modulesToStore = new WeakMap<webpack.Compilation, Set<webpack.Module>>();

function noteChangedModule(
  compilation: webpack.Compilation,
  module: webpack.Module,
) {
  getOrCreate(modulesToStore, compilation, () => new Set()).add(module);
}

/**
 * webpack writes a module to its persistent cache when it builds it, and a
 * module it restored from there is only written again by chance (when the
 * file it is stored in is rewritten). So a module whose errors or declaration
 * files changed without a build is stored here, as webpack stores one it
 * built. Otherwise the next build that takes it from the cache has what the
 * cache has: errors since fixed, or none where there are some now, and the
 * declaration files of before.
 *
 * `Compilation/modules` is the name webpack keeps its modules under.
 */
export function storeChangedModules(
  compilation: webpack.Compilation,
  callback: (error?: Error | null) => void,
) {
  const watched = filesToWatch.get(compilation);
  filesToWatch.delete(compilation);
  (watched === undefined
    ? Promise.resolve()
    : watchFiles(compilation, watched.module, watched.fileNames)
  )
    .then(() => {
      const modules = modulesToStore.get(compilation);
      modulesToStore.delete(compilation);
      const modulesCache = compilation.getCache('Compilation/modules');
      return Promise.all(
        Array.from(modules ?? [], module =>
          modulesCache.storePromise(module.identifier(), null, module),
        ),
      );
    })
    .then(
      () => callback(),
      (error: Error) => callback(error),
    );
}

interface FilesToWatch {
  module: webpack.Module;
  fileNames: string[];
}

/** See `watchFiles`. */
const filesToWatch = new WeakMap<webpack.Compilation, FilesToWatch>();

/**
 * Has webpack build a module again when one of these files changes or goes,
 * as it does for the files the module's loaders named. They are added to the
 * snapshot webpack took of those when it built the module, which is what it
 * checks before it takes the module from its cache.
 *
 * For the module that holds the declaration files of the project files that
 * no module is of: with no module built, no loader runs, and nothing would
 * emit them anew. A file added to the project is not seen this way.
 */
function watchFiles(
  compilation: webpack.Compilation,
  module: webpack.Module,
  fileNames: string[],
): Promise<void> {
  const buildInfo = module.buildInfo!;
  const snapshotOptions = compilation.options.snapshot.module;
  const snapshotBefore = buildInfo.snapshot;
  // Neither is there for a module webpack doesn't cache.
  if (!snapshotBefore || !snapshotOptions) {
    return Promise.resolve();
  }
  const { fileSystemInfo } = compilation;
  return new Promise((resolve, reject) => {
    fileSystemInfo.createSnapshot(
      compilation.compiler.fsStartTime ?? Date.now(),
      fileNames,
      null,
      null,
      snapshotOptions,
      (error, snapshot) => {
        if (error) {
          reject(error);
          return;
        }
        if (snapshot) {
          buildInfo.snapshot = fileSystemInfo.mergeSnapshots(
            snapshotBefore,
            snapshot,
          );
          buildInfo.tsLoaderWatchedFiles = fileNames;
          noteChangedModule(compilation, module);
        }
        resolve();
      },
    );
  });
}

/**
 * vue-loader makes two modules of a block's request, and only the inner one
 * reaches ts-loader. The errors go on one module only, or a build that
 * restores them from webpack's persistent cache reports them once per module.
 */
export function getErrorModule(
  modules: readonly webpack.Module[],
  loaderOptions: LoaderOptions,
): webpack.Module | undefined {
  return (
    modules.find(module => isModuleOfInstance(module, loaderOptions)) ??
    modules[0]
  );
}

export function isModuleOfInstance(
  module: webpack.Module,
  loaderOptions: LoaderOptions,
) {
  return module.buildInfo?.tsLoaderInstance === loaderOptions.instance;
}

/**
 * The module a file's errors belong on: the one that compiled it. webpack's
 * persistent cache keeps a module's errors and not the compilation's, so on
 * any other module, or on none, they are lost.
 */
export function getPendingModuleKey(
  instance: TSInstance,
  {
    resource,
    fileName,
  }: Pick<PendingTypeScriptDiagnostics, 'fileName' | 'resource'>,
): FilePath {
  return resource === undefined
    ? instance.resolvedFilePathCache(fileName)
    : getResourceKey(instance, resource);
}

/**
 * Not its fragment, so that the module of a file is found by the file's path
 * whatever fragment it was requested with.
 */
function getResourceKey(instance: TSInstance, resource: string): FilePath {
  const { path: resourcePath, query } = parseResource(resource);
  return instance.resolvedFilePathCache(resourcePath + query);
}

/**
 * `pendingDeclarationFiles` is never cleared, so a rebuild that doesn't touch a
 * file keeps its assets.
 *
 * On webpack 5 each file's are also kept with its module, as `emitFile` would
 * keep them: a build that takes every module from webpack's persistent cache
 * runs no loader, so nothing of ts-loader is there to emit them, and webpack
 * emits what the modules hold.
 */
export function emitPendingDeclarationFiles(
  instance: TSInstance,
  compilation: webpack.Compilation,
  getModulesByFile: () => ModulesByFile,
) {
  const { outputPath } = compilation.compiler;
  const hosts = isWebpack5 ? getInstanceModules(instance, compilation) : [];
  // The files of no module (a project file that webpack doesn't bundle) go
  // with the first of them.
  const fallbackHost = hosts.reduce<webpack.Module | undefined>(
    (first, module) =>
      first === undefined || module.identifier() < first.identifier()
        ? module
        : first,
    undefined,
  );
  // Not asked for with nothing to place, as in every transpileOnly build.
  const modulesByFile =
    hosts.length === 0 || instance.pendingDeclarationFiles.size === 0
      ? undefined
      : getModulesByFile();
  const filesByHost = new Map<
    webpack.Module,
    Map<string, PendingDeclarationFile>
  >();
  const unhostedFiles = new Map<string, PendingDeclarationFile>();

  const unbundledFileNames: string[] = [];
  for (const [filePath, emit] of instance.pendingDeclarationFiles) {
    const { files } = emit;
    const pending = instance.pendingDiagnostics.get(filePath);
    const ownHost = modulesByFile
      ?.get(
        pending === undefined
          ? filePath
          : getPendingModuleKey(instance, pending),
      )
      ?.find(module => isModuleOfInstance(module, instance.loaderOptions));
    const host = ownHost ?? fallbackHost;
    if (ownHost === undefined && files.length > 0) {
      // TypeScript's name has forward slashes; webpack wants the native path.
      unbundledFileNames.push(path.normalize(emit.fileName));
    }
    const hostFiles =
      host === undefined
        ? unhostedFiles
        : getOrCreate(filesByHost, host, () => new Map());
    for (const file of files) {
      hostFiles.set(toAssetPath(outputPath, file.fileName), file);
    }
  }

  const assetPathsBefore = new Set<string>();
  const concatenatedModules = getConcatenatedModules(compilation);
  for (const host of hosts) {
    const buildInfo = host.buildInfo!;
    const hostFiles = filesByHost.get(host);
    const keysBefore = new Set<string>(buildInfo.tsLoaderDeclarationAssets);
    let changed = keysBefore.size !== (hostFiles?.size ?? 0);
    for (const [assetPath, file] of hostFiles ?? []) {
      const key = toModuleAssetKey(assetPath);
      const assetBefore: webpack.sources.Source | undefined = keysBefore.has(
        key,
      )
        ? buildInfo.assets?.[key]
        : undefined;
      // The one a new process restored with the module, if it is the same.
      file.asset ??=
        assetBefore !== undefined && String(assetBefore.source()) === file.text
          ? assetBefore
          : createAsset(file.text);
      changed ||= assetBefore !== file.asset;
    }
    for (const key of keysBefore) {
      assetPathsBefore.add(compilation.getPath(key, {}));
    }
    // As webpack lists an asset it emits for a module, so that the stats of
    // a build don't depend on what came from the cache.
    for (const chunk of compilation.chunkGraph.getModuleChunksIterable(
      concatenatedModules.get(host) ?? host,
    )) {
      for (const assetPath of hostFiles?.keys() ?? []) {
        chunk.auxiliaryFiles.add(assetPath);
      }
    }
    if (!changed) {
      continue;
    }
    const assets: Record<string, webpack.sources.Source> = (buildInfo.assets ??=
      Object.create(null));
    for (const key of keysBefore) {
      delete assets[key];
    }
    const keys: string[] = [];
    for (const [assetPath, file] of hostFiles ?? []) {
      const key = toModuleAssetKey(assetPath);
      assets[key] = file.asset as webpack.sources.Source;
      keys.push(key);
    }
    buildInfo.tsLoaderDeclarationAssets = keys.length === 0 ? undefined : keys;
    noteChangedModule(compilation, host);
  }

  if (fallbackHost !== undefined && unbundledFileNames.length > 0) {
    const watchedBefore: readonly string[] =
      fallbackHost.buildInfo!.tsLoaderWatchedFiles ?? [];
    // What an unbundled file imports that no module is of either.
    for (const fileName of instance.declarationInputFileNames ?? []) {
      unbundledFileNames.push(path.normalize(fileName));
    }
    unbundledFileNames.sort();
    if (
      watchedBefore.length !== unbundledFileNames.length ||
      unbundledFileNames.some((name, index) => name !== watchedBefore[index])
    ) {
      filesToWatch.set(compilation, {
        module: fallbackHost,
        fileNames: unbundledFileNames,
      });
    }
  }

  // webpack emitted what the modules held before this build's check.
  const emittedFiles = new Map(unhostedFiles);
  for (const hostFiles of filesByHost.values()) {
    for (const [assetPath, file] of hostFiles) {
      emittedFiles.set(assetPath, file);
    }
  }
  for (const assetPath of assetPathsBefore) {
    if (!emittedFiles.has(assetPath) && compilation.getAsset(assetPath)) {
      compilation.deleteAsset(assetPath);
    }
  }
  for (const [assetPath, file] of emittedFiles) {
    file.asset ??= createAsset(file.text);
    emitAsset(
      compilation,
      assetPath,
      file.asset,
      assetPathsBefore.has(assetPath),
    );
  }
}

function getInstanceModules(
  instance: TSInstance,
  compilation: webpack.Compilation,
): webpack.Module[] {
  const modules = new Set<webpack.Module>();
  forEachModule(compilation, module => {
    if (isModuleOfInstance(module, instance.loaderOptions)) {
      modules.add(module);
    }
  });
  return Array.from(modules);
}

/** A concatenated module has the assets, and the chunks, of its modules. */
function getConcatenatedModules(
  compilation: webpack.Compilation,
): Map<webpack.Module, webpack.Module> {
  const concatenatedModules = new Map<webpack.Module, webpack.Module>();
  for (const module of compilation.modules) {
    for (const part of (module as Partial<ConcatenatedModule>).modules ?? []) {
      concatenatedModules.set(part, module);
    }
  }
  return concatenatedModules;
}

/**
 * webpack reads the name a module holds an asset under as a template, in
 * which `[name]` or `[id]` in a file's path would be replaced.
 */
function toModuleAssetKey(assetPath: string): string {
  return assetPath.replace(/\[([\w:]+)\]/g, '[\\$1\\]');
}

export function buildTypeScriptErrors(
  instance: TSInstance,
  diagnostics: readonly Diagnostic[],
  context: string,
  module: webpack.Module | undefined,
  names: ErrorFileNames = {},
): webpack.WebpackError[] {
  const { ignoreDiagnostics } = instance.loaderOptions;
  const { matchesReportFiles } = instance;
  // `reportFiles` chooses among source files. TypeScript 7 places a config
  // or whole-program error in tsconfig.json, which no pattern is written for.
  const isInSourceFile = names.fallbackFile === undefined;

  return instance
    .sortAndDeduplicateDiagnostics(diagnostics)
    .filter(
      diagnostic =>
        !ignoreDiagnostics.includes(diagnostic.code) &&
        (matchesReportFiles === undefined ||
          !isInSourceFile ||
          diagnostic.fileName === undefined ||
          matchesReportFiles(diagnostic.fileName)),
    )
    .map(diagnostic =>
      buildTypeScriptError(instance, diagnostic, context, module, names),
    );
}

/**
 * picomatch only treats `\` as a separator when told it's on Windows, and
 * then a pattern can no longer use it to escape a glob character.
 */
function toGlobMatchablePath(relativePath: string) {
  return path.sep === '\\' ? toForwardSlashPath(relativePath) : relativePath;
}

/**
 * Patterns are relative to `context`, webpack's own: the same for every file.
 */
export function makeReportFilesMatcher(
  reportFiles: readonly string[],
  context: string,
): TSInstance['matchesReportFiles'] {
  if (reportFiles.length === 0) {
    return undefined;
  }

  const positivePatterns: string[] = [];
  const negativePatterns: string[] = [];

  for (const pattern of reportFiles) {
    if (pattern.startsWith('!')) {
      negativePatterns.push(pattern.slice(1));
    } else {
      positivePatterns.push(pattern);
    }
  }

  const matchPositive = picomatch(
    positivePatterns.length > 0 ? positivePatterns : ['**'],
  );
  const matchNegative =
    negativePatterns.length > 0 ? picomatch(negativePatterns) : null;

  return (fileName: string) => {
    const relativePath = toGlobMatchablePath(path.relative(context, fileName));
    return (
      matchPositive(relativePath) &&
      !(matchNegative && matchNegative(relativePath))
    );
  };
}

export interface ErrorFileNames {
  /**
   * For config and whole-program diagnostics. Classic ts-loader gave them no
   * position of their own, so the position TypeScript 7 attaches (into
   * tsconfig.json) is ignored and this file is named instead.
   */
  fallbackFile?: string;
  /** The file's real path, when the API knows it under another name. */
  displayFileName?: string;
}

function buildTypeScriptError(
  instance: TSInstance,
  diagnostic: Diagnostic,
  context: string,
  module: webpack.Module | undefined,
  { fallbackFile = '', displayFileName }: ErrorFileNames,
) {
  const located = fallbackFile === '' ? diagnostic : undefined;
  const start = toFileLocation(located?.startPosition);
  const end =
    located && located.end > located.pos
      ? toFileLocation(located.endPosition)
      : undefined;
  const diagnosticFile = located?.fileName
    ? path.normalize(displayFileName ?? located.fileName)
    : '';
  const errorInfo: ErrorInfo = {
    code: diagnostic.code,
    severity: (diagnosticCategoryNames[diagnostic.category] ??
      'error') as Severity,
    content: instance.flattenDiagnosticMessage(diagnostic, EOL),
    file: diagnosticFile,
    line: start === undefined ? 0 : start.line,
    character: start === undefined ? 0 : start.character,
    context,
  };

  const message =
    instance.loaderOptions.errorFormatter === undefined
      ? defaultErrorFormatter(errorInfo, instance.colors)
      : instance.loaderOptions.errorFormatter(errorInfo, instance.colors);

  const error = makeError(
    instance.loaderOptions,
    message,
    diagnosticFile || fallbackFile,
    start,
    end,
  );

  // So webpack's stats can place an error that is only on `compilation.errors`.
  if (module) {
    error.module = module;
  }

  return error;
}

/**
 * TypeScript counts lines and characters from zero; webpack and the error
 * formatter count from one.
 */
function toFileLocation(
  position: Diagnostic['startPosition'],
): FileLocation | undefined {
  return (
    position && { line: position.line + 1, character: position.character + 1 }
  );
}

export type ModulesByFile = ReadonlyMap<FilePath, readonly webpack.Module[]>;

/** Walks every module of the build, so it's called once per build. */
export function determineModulesByFile(
  compilation: webpack.Compilation,
  instance: TSInstance,
): ModulesByFile {
  const modulesByFile = new Map<FilePath, webpack.Module[]>();

  forEachModule(compilation, module => {
    const resource = (module as webpack.NormalModule).resource;
    if (!resource) {
      return;
    }

    const fileModules = getOrCreate(
      modulesByFile,
      getResourceKey(instance, resource),
      () => [],
    );
    if (!fileModules.includes(module)) {
      fileModules.push(module);
    }
  });

  return modulesByFile;
}

/**
 * Every module of the build, by the time ts-loader reports. webpack 5 lists
 * a concatenated module in place of its root (in production mode, an entry
 * file with ES module imports); the modules joined to the root stay listed.
 * The root is the module of its file still: the one webpack keeps in its
 * persistent cache, errors and all.
 *
 * Not on webpack 4, which has no such cache.
 */
export function forEachModule(
  compilation: webpack.Compilation,
  callback: (module: webpack.Module) => void,
) {
  compilation.modules.forEach(module => {
    callback(module);
    const { rootModule } = module as Partial<ConcatenatedModule>;
    if (isWebpack5 && rootModule) {
      callback(rootModule);
    }
  });
}

interface ConcatenatedModule {
  rootModule: webpack.Module;
  /** The root among them. */
  modules: webpack.Module[];
}

/**
 * Removes the errors `pendingDiagnostics` is about to report again. An error
 * stays if its module has no entry there, as nothing else reports it: webpack
 * restored the module from its persistent cache, or the error is a broken
 * tsconfig.json's.
 */
function removeCompilationTSLoaderErrors(
  compilation: webpack.Compilation,
  instance: TSInstance,
) {
  const pendingModuleKeys = new Set<FilePath>();
  for (const pending of instance.pendingDiagnostics.values()) {
    pendingModuleKeys.add(getPendingModuleKey(instance, pending));
  }
  compilation.errors = compilation.errors.filter(error => {
    if (!isTSLoaderModuleError(error, instance.loaderOptions)) {
      return true;
    }
    const module = error.module as webpack.NormalModule | undefined;
    return (
      !!module?.resource &&
      !pendingModuleKeys.has(getResourceKey(instance, module.resource))
    );
  });
}

/**
 * An error that names `fileName` and no source file: the config's, of a file
 * that was compiled while it couldn't be used.
 */
export function hasModuleErrorNaming(
  compilation: webpack.Compilation,
  fileName: string,
  loaderOptions: LoaderOptions,
) {
  return compilation.errors.some(
    error =>
      isTSLoaderModuleError(error, loaderOptions) && error.file === fileName,
  );
}

/**
 * A module cached before `tsLoaderInstance` was recorded is only recognised by
 * the errors it holds.
 */
export function isRestoredModuleOfInstance(
  compilation: webpack.Compilation,
  module: webpack.Module,
  loaderOptions: LoaderOptions,
) {
  return (
    !wasModuleBuilt(compilation, module) &&
    (isModuleOfInstance(module, loaderOptions) ||
      moduleHasTSLoaderErrors(module, loaderOptions))
  );
}

function moduleHasTSLoaderErrors(
  module: webpack.Module,
  loaderOptions: LoaderOptions,
) {
  for (const error of getModuleErrors(module)) {
    if (isTSLoaderModuleError(error, loaderOptions)) {
      return true;
    }
  }
  return false;
}

/**
 * What webpack's cache keeps of each of the module's ts-loader errors: two
 * lists that are the same need no storing again. The position is not always
 * in the message: an `errorFormatter` can leave it out.
 */
function getTSLoaderErrorKeys(
  module: webpack.Module,
  loaderOptions: LoaderOptions,
): string[] {
  const keys: string[] = [];
  for (const error of getModuleErrors(module)) {
    if (isTSLoaderModuleError(error, loaderOptions)) {
      keys.push(JSON.stringify([error.message, error.loc]));
    }
  }
  return keys;
}

/** Returns whether the module held any. */
function removeModuleTSLoaderErrors(
  module: webpack.Module,
  loaderOptions: LoaderOptions,
): boolean {
  if (!moduleHasTSLoaderErrors(module, loaderOptions)) {
    return false;
  }
  const errors = Array.from(getModuleErrors(module)).filter(
    error => !isTSLoaderModuleError(error, loaderOptions),
  );
  setModuleErrors(module, errors);
  return true;
}

/**
 * Also off the compilation, which has the errors from its modules by the time
 * ts-loader reports.
 */
export function removeTSLoaderErrorsOfModules(
  compilation: webpack.Compilation,
  modules: readonly webpack.Module[],
  loaderOptions: LoaderOptions,
) {
  const modulesWithErrors = new Set<webpack.Module>();
  for (const module of modules) {
    if (removeModuleTSLoaderErrors(module, loaderOptions)) {
      modulesWithErrors.add(module);
    }
  }
  if (modulesWithErrors.size === 0) {
    return;
  }
  for (const module of modulesWithErrors) {
    if (!wasModuleBuilt(compilation, module)) {
      noteChangedModule(compilation, module);
    }
  }
  compilation.errors = compilation.errors.filter(
    error =>
      !(
        isTSLoaderModuleError(error, loaderOptions) &&
        error.module !== undefined &&
        error.module !== null &&
        modulesWithErrors.has(error.module)
      ),
  );
}

/** Of any error: `compilation.errors` is typed as holding plain ones. */
function isTSLoaderModuleError(
  error: Error,
  loaderOptions: LoaderOptions,
): error is webpack.WebpackError {
  return (
    (error as webpack.WebpackError)?.details === tsLoaderSource(loaderOptions)
  );
}

function defaultErrorFormatter(error: ErrorInfo, colors: Colors) {
  const messageColor =
    error.severity === 'warning' ? colors.bold.yellow : colors.bold.red;

  return (
    colors.grey('[tsl] ') +
    messageColor(error.severity.toUpperCase()) +
    (error.file === ''
      ? ''
      : messageColor(' in ') +
        colors.bold.cyan(`${error.file}(${error.line},${error.character})`)) +
    EOL +
    messageColor(`      TS${error.code}: ${error.content}`)
  );
}
