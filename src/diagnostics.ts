import { EOL } from 'os';
import * as path from 'path';
import picomatch from 'picomatch';
import { promisify } from 'util';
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
 * Returns the entries of files that have no module, with the errors reported
 * for them, and the child compilations that list the rest.
 */
export function reportPendingTypeScriptDiagnostics(
  instance: TSInstance,
  compilation: webpack.Compilation,
  getModulesByFile: () => ModulesByFile,
) {
  const withoutModule: PendingTypeScriptDiagnostics[] = [];
  const listingChildren = new Set<webpack.Compilation>();
  if (instance.pendingDiagnostics.size === 0) {
    return { withoutModule, listingChildren };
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

  // By message: webpack's persistent cache doesn't keep an error's file.
  const childByError = new Map<string, webpack.Compilation>();
  for (const child of getChildCompilations(compilation)) {
    child.errors.forEach(({ message }) => childByError.set(message, child));
  }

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
        // A child compiler's ts-loader may have the file in its build.
        const unlisted = errors.filter(error => {
          const child = childByError.get(error.message);
          if (child !== undefined) {
            listingChildren.add(child);
          }
          return child === undefined;
        });
        compilation.errors.push(...unlisted);
        withoutModule.push({ ...pending, errors: unlisted });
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

  updateConcatenatedModuleErrors(compilation, error =>
    isTSLoaderModuleError(error, instance.loaderOptions),
  );
  return { withoutModule, listingChildren };
}

/** The compilations made from this one, at any depth. */
function* getChildCompilations(
  compilation: webpack.Compilation,
): Generator<webpack.Compilation> {
  for (const child of compilation.children) {
    yield child;
    yield* getChildCompilations(child);
  }
}

/**
 * webpack's persistent cache keeps a module's errors and not the
 * compilation's, so a build taken whole from it would lack the errors of
 * files that have no module. One module of the instance keeps a marked copy
 * of each. A build that ts-loader runs in takes the copies away again, as it
 * reports the errors themselves.
 */
export function storeProjectErrorsWithModule(
  instance: TSInstance,
  compilation: webpack.Compilation,
  withoutModule: readonly PendingTypeScriptDiagnostics[],
  listingChildren: ReadonlySet<webpack.Compilation>,
) {
  const { cache } = compilation.compiler.options;
  // A child compiler's instance ends with its compilation, so the next build
  // lacks these errors whenever its modules all come from webpack's cache, of
  // any kind.
  if (
    !isWebpack5 ||
    (!compilation.compiler.isChild() &&
      (typeof cache !== 'object' || cache.type !== 'filesystem'))
  ) {
    return;
  }
  const { loaderOptions } = instance;
  // Not an instance's own source, which starts with `ts-loader-`.
  const mark = `project-${tsLoaderSource(loaderOptions)}`;
  const isCopy = (error: Error) =>
    (error as webpack.WebpackError).details === mark;
  const toText = (errors: Error[]) =>
    errors.map(({ message }) => message).join('\n');
  const isKeeper = (module: webpack.Module) =>
    module.buildInfo?.tsLoaderProjectFiles !== undefined;
  const isImported = (module: webpack.Module) =>
    Array.from(compilation.moduleGraph.getIncomingConnections(module)).some(
      ({ originModule }) =>
        originModule &&
        originModule !== module &&
        isModuleOfInstance(originModule, loaderOptions),
    );
  // By identifier: webpack's order varies.
  const first = (modules: webpack.Module[]) =>
    modules.reduce<webpack.Module | undefined>(
      (a, b) => (a && a.identifier() < b.identifier() ? a : b),
      undefined,
    );

  compilation.errors = compilation.errors.filter(error => !isCopy(error));
  const copiesBefore = new Map<webpack.Module, string>();
  const modules = Array.from(getInstanceModules(instance, compilation));
  for (const module of modules) {
    const errors = Array.from(getModuleErrors(module));
    const copies = errors.filter(isCopy);
    if (copies.length > 0) {
      copiesBefore.set(module, toText(copies));
      setModuleErrors(
        module,
        errors.filter(error => !isCopy(error)),
      );
    }
  }

  if (withoutModule.length === 0 && copiesBefore.size === 0) {
    return;
  }
  // The one before if any. Else one that no other module of the instance
  // imports: a watching webpack builds the keeper again when a file without a
  // module is saved, and ts-loader then checks all that imports it.
  const keeper =
    first(modules.filter(isKeeper)) ??
    first(modules.filter(module => !isImported(module))) ??
    first(modules);
  if (keeper === undefined) {
    return;
  }

  const copies: Error[] = [];
  for (const error of withoutModule.flatMap(({ errors }) => errors)) {
    // No position: webpack would show it as one in the keeper.
    const copy = makeError(loaderOptions, error.message, error.file ?? '');
    copy.details = mark;
    addErrorToModule(keeper, copy);
    copies.push(copy);
  }
  // As webpack spells them: it watches what a module's snapshot lists, and
  // takes TypeScript's spelling on Windows for a file that has gone.
  const fileNames = withoutModule.map(({ fileName }) =>
    path.normalize(fileName),
  );
  // An error that a child compilation lists has no copy. What the child
  // compilation lists can change with any file it is built from.
  for (const child of listingChildren) {
    for (const fileName of child.fileDependencies) {
      fileNames.push(fileName);
    }
  }
  fileNames.sort();
  const buildInfo = keeper.buildInfo!;
  if (
    fileNames.length > 0 &&
    String(buildInfo.tsLoaderProjectFiles) !== String(fileNames)
  ) {
    buildInfo.tsLoaderProjectFiles = fileNames;
    noteChangedModule(compilation, keeper);
  }
  for (const module of new Set([...copiesBefore.keys(), keeper])) {
    const now = module === keeper ? toText(copies) : '';
    if ((copiesBefore.get(module) ?? '') !== now) {
      noteChangedModule(compilation, module);
    }
  }
  updateConcatenatedModuleErrors(compilation, isCopy);
}

/**
 * No module depends on a file that webpack doesn't bundle, or on what a child
 * compilation is built from. With them in its snapshot, the module that keeps
 * the errors is built again when one changes, and so ts-loader checks them.
 */
async function addProjectFilesToSnapshot(
  { fileSystemInfo, compiler, options }: webpack.Compilation,
  { buildInfo }: webpack.Module,
) {
  const fileNames = buildInfo?.tsLoaderProjectFiles;
  if (!fileNames || !buildInfo?.snapshot) {
    return;
  }
  // A start time as a module's own has: merged with a snapshot that has
  // none, the module's would no longer catch a file saved during the build.
  const snapshot = await promisify(
    fileSystemInfo.createSnapshot.bind(fileSystemInfo),
  )(
    compiler.fsStartTime || Date.now(),
    fileNames,
    null,
    null,
    options.snapshot.module,
  );
  // Without one, webpack couldn't make it: the module is stored as it is.
  if (snapshot) {
    buildInfo.snapshot = fileSystemInfo.mergeSnapshots(
      buildInfo.snapshot,
      snapshot,
    );
  }
}

/**
 * A concatenated module has the errors its modules had when webpack made
 * it, which is before ts-loader reports. webpack's stats count them
 * (`[1 error]`), so those that `follow` are made to.
 */
function updateConcatenatedModuleErrors(
  compilation: webpack.Compilation,
  follow: (error: Error) => boolean,
) {
  if (!isWebpack5) {
    return;
  }
  compilation.modules.forEach(module => {
    const { modules } = module as Partial<ConcatenatedModule>;
    if (modules === undefined) {
      return;
    }
    const errors = Array.from(getModuleErrors(module));
    const following = modules.flatMap(concatenated =>
      Array.from(getModuleErrors(concatenated)).filter(follow),
    );
    if (following.length > 0 || errors.some(follow)) {
      setModuleErrors(module, [
        ...errors.filter(error => !follow(error)),
        ...following,
      ]);
    }
  });
}

/**
 * Modules whose errors or declaration files changed in a compilation that
 * didn't build them.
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
 * restored one only by chance. So a module whose errors or declaration files
 * changed without a build is written here, or the next build would restore
 * the old ones.
 *
 * `Compilation/modules` is the name webpack keeps its modules under.
 */
export function storeChangedModules(
  compilation: webpack.Compilation,
  callback: (error?: Error | null) => void,
) {
  const modules = modulesToStore.get(compilation) ?? [];
  modulesToStore.delete(compilation);
  const modulesCache = compilation.getCache('Compilation/modules');
  Promise.all(
    Array.from(modules, module =>
      addProjectFilesToSnapshot(compilation, module).then(() =>
        modulesCache.storePromise(module.identifier(), null, module),
      ),
    ),
  ).then(() => callback(), callback);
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
 * On webpack 5 a bundled file's declarations are also stored in its module
 * (`buildInfo.assets`). webpack emits them from there in a build it takes
 * from its persistent cache, where no loader runs.
 */
export function emitPendingDeclarationFiles(
  instance: TSInstance,
  compilation: webpack.Compilation,
  getModulesByFile: () => ModulesByFile,
) {
  const { outputPath } = compilation.compiler;
  const hosts = isWebpack5
    ? getInstanceModules(instance, compilation)
    : new Set<webpack.Module>();
  // Costly, so only done when there are declarations to store.
  const modulesByFile =
    hosts.size === 0 || instance.pendingDeclarationFiles.size === 0
      ? undefined
      : getModulesByFile();
  const emittedFiles = new Map<string, PendingDeclarationFile>();
  const pathsByHost = new Map<webpack.Module, Set<string>>();

  for (const [filePath, emit] of instance.pendingDeclarationFiles) {
    const host = modulesByFile
      ?.get(getDeclarationHostKey(instance, filePath))
      ?.find(module => isModuleOfInstance(module, instance.loaderOptions));
    for (const file of emit.files) {
      const assetPath = toAssetPath(outputPath, file.fileName);
      emittedFiles.set(assetPath, file);
      if (host !== undefined) {
        getOrCreate(pathsByHost, host, () => new Set()).add(assetPath);
      }
    }
  }

  // Remove what webpack emitted from the cache: emitting a path again with
  // different content is reported as a conflict.
  for (const host of hosts) {
    for (const key of host.buildInfo!.tsLoaderDeclarationAssets ?? []) {
      compilation.deleteAsset(compilation.getPath(key, {}));
    }
  }

  const concatenatedModules = getConcatenatedModuleByInnerModule(compilation);
  for (const host of hosts) {
    const buildInfo = host.buildInfo!;
    const hostPaths = Array.from(pathsByHost.get(host) ?? []);
    const keysBefore = new Set<string>(buildInfo.tsLoaderDeclarationAssets);
    let changed = hostPaths.length !== keysBefore.size;
    const assetsNow = hostPaths.map(assetPath => {
      const key = escapePathTemplate(assetPath);
      const file = emittedFiles.get(assetPath)!;
      const assetBefore: webpack.sources.Source | undefined = keysBefore.has(
        key,
      )
        ? buildInfo.assets?.[key]
        : undefined;
      // An unchanged asset is reused, so webpack doesn't write the file again.
      file.asset ??=
        assetBefore !== undefined && String(assetBefore.source()) === file.text
          ? assetBefore
          : createAsset(file.text);
      changed ||= assetBefore !== file.asset;
      return [key, file.asset] as const;
    });
    // List the files under the module's chunks, as webpack does for a cached
    // module. Stats are then the same whether or not the cache was used.
    for (const chunk of compilation.chunkGraph.getModuleChunksIterable(
      concatenatedModules.get(host) ?? host,
    )) {
      hostPaths.forEach(assetPath => chunk.auxiliaryFiles.add(assetPath));
    }
    if (changed) {
      const assets = (buildInfo.assets ??= Object.create(null));
      keysBefore.forEach(key => delete assets[key]);
      Object.assign(assets, Object.fromEntries(assetsNow));
      buildInfo.tsLoaderDeclarationAssets = assetsNow.map(([key]) => key);
      noteChangedModule(compilation, host);
    }
  }

  for (const [assetPath, file] of emittedFiles) {
    file.asset ??= createAsset(file.text);
    emitAsset(compilation, assetPath, file.asset);
  }
}

/**
 * A file can have several modules, and only one may store its declarations:
 * two cached copies that differ are a conflict. It is the module requested
 * without a query or, for a made-up file name, the one of its resource.
 */
function getDeclarationHostKey(
  instance: TSInstance,
  filePath: FilePath,
): FilePath {
  const resource = instance.pendingDiagnostics.get(filePath)?.resource;
  return resource === undefined ||
    getResourceKey(instance, parseResource(resource).path) === filePath
    ? filePath
    : getResourceKey(instance, resource);
}

function getInstanceModules(
  instance: TSInstance,
  compilation: webpack.Compilation,
): Set<webpack.Module> {
  const modules = new Set<webpack.Module>();
  forEachModule(compilation, module => {
    if (isModuleOfInstance(module, instance.loaderOptions)) {
      modules.add(module);
    }
  });
  return modules;
}

function getConcatenatedModuleByInnerModule(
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

/** webpack treats an asset key as a path template, so `[name]` is escaped. */
function escapePathTemplate(assetPath: string): string {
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
