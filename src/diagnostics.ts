import { EOL } from 'os';
import * as path from 'path';
import picomatch from 'picomatch';
import * as webpack from 'webpack';
import type { Diagnostic } from 'typescript/sync';

import type { Colors } from './colors';
import type {
  ErrorInfo,
  FileLocation,
  FilePath,
  LoaderOptions,
  PendingTypeScriptDiagnostics,
  Severity,
  TSInstance,
} from './types';
import {
  addErrorToModule,
  getOrCreate,
  isWebpack5,
  makeError,
  toAssetPath,
  toForwardSlashPath,
  tsLoaderSource,
} from './loaderUtils';

/** Indexed by TypeScript's DiagnosticCategory: Warning, Error, Suggestion, Message */
const diagnosticCategoryNames = [
  'warning',
  'error',
  'suggestion',
  'message',
] as const;

export function reportTypeScriptErrors(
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

/**
 * Reports the diagnostics gathered while type checking (when: see
 * addPostCompileHooks): on the compilation, and on one module of the file
 * (see getErrorModule).
 *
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
  // storeModulesWithChangedErrors.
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
      // A project file that webpack doesn't bundle. Not a file compiled
      // under a name ts-loader made up, such as a `.vue` file's script or
      // template, whose module has left the build: TypeScript has only what
      // ts-loader last gave it, which nothing keeps up to date. The errors
      // are kept, since webpack can bring the module back from its cache
      // without running the loaders.
      if (moduleKey === filePath) {
        compilation.errors.push(...errors);
      }
      continue;
    }

    associatedModules.forEach(module => {
      if (!wasModuleBuilt(compilation, module) && !errorsBefore.has(module)) {
        errorsBefore.set(
          module,
          getTSLoaderErrorKeys(module, instance.loaderOptions),
        );
      }
      // Also with no errors to report: the module may hold ones since fixed.
      if (moduleHasTSLoaderErrors(module, instance.loaderOptions)) {
        removeModuleTSLoaderError(module, instance.loaderOptions);
      }
    });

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
      noteChangedErrors(compilation, module);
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
    if (moduleHasTSLoaderErrors(module, loaderOptions)) {
      removeModuleTSLoaderError(module, loaderOptions);
    }
    modules.forEach(concatenated => {
      for (const error of getModuleErrors(concatenated)) {
        if (isTSLoaderModuleError(error, loaderOptions)) {
          module.addError(error);
        }
      }
    });
  });
}

/**
 * The modules whose errors ts-loader changed in a compilation that didn't
 * build them: the end-of-build check found other errors in a file than the
 * ones webpack restored with its module.
 */
const modulesWithChangedErrors = new WeakMap<
  webpack.Compilation,
  Set<webpack.Module>
>();

function noteChangedErrors(
  compilation: webpack.Compilation,
  module: webpack.Module,
) {
  getOrCreate(modulesWithChangedErrors, compilation, () => new Set()).add(
    module,
  );
}

/**
 * webpack writes a module to its persistent cache when it builds it, and a
 * module it restored from there is only written again by chance (when the
 * file it is stored in is rewritten). So a module whose errors changed
 * without a build is stored here, as webpack stores one it built. Otherwise
 * the next build that takes it from the cache reports what the cache has:
 * errors since fixed, or none where there are some now.
 *
 * `Compilation/modules` is the name webpack keeps its modules under.
 */
export function storeModulesWithChangedErrors(
  compilation: webpack.Compilation,
  callback: (error?: Error | null) => void,
) {
  const modules = modulesWithChangedErrors.get(compilation);
  if (modules === undefined) {
    callback();
    return;
  }
  modulesWithChangedErrors.delete(compilation);
  const modulesCache = compilation.getCache('Compilation/modules');
  Promise.all(
    Array.from(modules, module =>
      modulesCache.storePromise(module.identifier(), null, module),
    ),
  ).then(
    () => callback(),
    (error: Error) => callback(error),
  );
}

/**
 * Of a file's modules, the one its errors go on: the first this instance
 * compiled, or the first of them all if it compiled none (a project file
 * that only other loaders bundle). vue-loader makes two modules of a
 * block's request, and only the inner one reaches ts-loader.
 *
 * Only one, or a build that restores them from webpack's persistent cache
 * reports the errors once per module.
 */
export function getErrorModule(
  modules: readonly webpack.Module[],
  loaderOptions: LoaderOptions,
): webpack.Module | undefined {
  return (
    modules.find(
      module => module.buildInfo?.tsLoaderInstance === loaderOptions.instance,
    ) ?? modules[0]
  );
}

/**
 * The key in `ModulesByFile` of the module a file's errors belong on: the
 * one that compiled it, whatever other errors it has. webpack's persistent
 * cache keeps a module's errors and not the compilation's, so on any other
 * module, or on none, they are lost when that module is restored from it.
 */
export function getPendingModuleKey(
  instance: TSInstance,
  {
    resource,
    fileName,
  }: Pick<PendingTypeScriptDiagnostics, 'fileName' | 'resource'>,
): FilePath {
  return instance.resolvedFilePathCache(resource ?? fileName);
}

/**
 * Emits the declaration files as webpack assets. `pendingDeclarationFiles`
 * is never cleared, so a rebuild that doesn't touch a file keeps its assets.
 */
export function emitPendingDeclarationFiles(
  instance: TSInstance,
  compilation: webpack.Compilation,
) {
  for (const { files } of instance.pendingDeclarationFiles.values()) {
    for (const { fileName, text } of files) {
      const assetPath = toAssetPath(compilation.compiler.outputPath, fileName);

      if (isWebpack5) {
        compilation.emitAsset(assetPath, new webpack.sources.RawSource(text));
      } else {
        (
          compilation as unknown as {
            assets: Record<
              string,
              { source: () => string; size: () => number }
            >;
          }
        ).assets[assetPath] = {
          source: () => text,
          size: () => Buffer.byteLength(text, 'utf8'),
        };
      }
    }
  }
}

/**
 * Diagnostics as webpack errors: deduplicated, and without those the
 * `ignoreDiagnostics` and `reportFiles` options leave out.
 */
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

  return instance.typeScriptApiInstance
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
 * A file must match a positive pattern and no negative (`!`-prefixed) one.
 * `undefined` when `reportFiles` is empty: nothing is filtered.
 *
 * Patterns are relative to `context`, webpack's own: the same for every
 * file, whichever folder its module is in.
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
   * file or position of their own, so the position TypeScript 7 attaches
   * (into tsconfig.json) is ignored and this file is named instead.
   */
  fallbackFile?: string;
  /**
   * The file's real path, when the API knows it under another name (see
   * toApiFacingFileName).
   */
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
    content: instance.typeScriptApiInstance.flattenDiagnosticMessage(
      diagnostic,
      EOL,
    ),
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

/** A file can have more than one module. */
export type ModulesByFile = ReadonlyMap<FilePath, readonly webpack.Module[]>;

/**
 * Walks every module of the build, so it's called once per build - see
 * `report` in index.ts.
 */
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
      instance.resolvedFilePathCache(resource),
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
 * stays if its module has no entry there and wasn't built: webpack restored
 * the module from its persistent cache, and the error with it, so nothing
 * else reports it.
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
    const webpackError = error as webpack.WebpackError;
    if (!isTSLoaderModuleError(webpackError, instance.loaderOptions)) {
      return true;
    }
    const module = webpackError.module as webpack.NormalModule | undefined;
    return (
      !!module?.resource &&
      !wasModuleBuilt(compilation, module) &&
      !pendingModuleKeys.has(instance.resolvedFilePathCache(module.resource))
    );
  });
}

/**
 * Whether webpack took the module from its cache, not built it in this
 * compilation, and this ts-loader instance is the one that compiled it. A
 * module cached before `tsLoaderInstance` was recorded is only recognised by
 * the errors it holds.
 */
export function isRestoredModuleOfInstance(
  compilation: webpack.Compilation,
  module: webpack.Module,
  loaderOptions: LoaderOptions,
) {
  return (
    !wasModuleBuilt(compilation, module) &&
    (module.buildInfo?.tsLoaderInstance === loaderOptions.instance ||
      moduleHasTSLoaderErrors(module, loaderOptions))
  );
}

/** Always true on webpack 4, which has no persistent cache to restore from. */
export function wasModuleBuilt(
  compilation: webpack.Compilation,
  module: webpack.Module,
) {
  return !isWebpack5 || compilation.builtModules.has(module);
}

/** webpack 4 keeps a module's errors in a plain array. */
interface Webpack4Module {
  errors?: webpack.WebpackError[];
}

function getModuleErrors(
  module: webpack.Module,
): Iterable<webpack.WebpackError> {
  return (
    (isWebpack5
      ? module.getErrors()
      : (module as unknown as Webpack4Module).errors) ?? []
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

function removeModuleTSLoaderError(
  module: webpack.Module,
  loaderOptions: LoaderOptions,
) {
  const errors = Array.from(getModuleErrors(module)).filter(
    error => !isTSLoaderModuleError(error, loaderOptions),
  );
  if (isWebpack5) {
    // webpack 5 can only clear a module's warnings along with its errors.
    const warnings = Array.from(module.getWarnings() ?? []);
    module.clearWarningsAndErrors();
    warnings.forEach(warning => module.addWarning(warning));
    errors.forEach(error => module.addError(error));
  } else {
    (module as unknown as Webpack4Module).errors = errors;
  }
}

/**
 * Takes this instance's errors off the modules that hold any, and off the
 * compilation, which has them from its modules by the time ts-loader
 * reports.
 */
export function removeTSLoaderErrorsOfModules(
  compilation: webpack.Compilation,
  modules: readonly webpack.Module[],
  loaderOptions: LoaderOptions,
) {
  const modulesWithErrors = new Set(
    modules.filter(module => moduleHasTSLoaderErrors(module, loaderOptions)),
  );
  if (modulesWithErrors.size === 0) {
    return;
  }
  modulesWithErrors.forEach(module => {
    removeModuleTSLoaderError(module, loaderOptions);
    if (!wasModuleBuilt(compilation, module)) {
      noteChangedErrors(compilation, module);
    }
  });
  compilation.errors = compilation.errors.filter(error => {
    const webpackError = error as webpack.WebpackError;
    return !(
      isTSLoaderModuleError(webpackError, loaderOptions) &&
      webpackError.module !== undefined &&
      webpackError.module !== null &&
      modulesWithErrors.has(webpackError.module)
    );
  });
}

function isTSLoaderModuleError(
  error: webpack.WebpackError,
  loaderOptions: LoaderOptions,
) {
  return error?.details === tsLoaderSource(loaderOptions);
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
