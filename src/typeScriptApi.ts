import * as fs from 'fs';
import { EOL } from 'os';
import * as path from 'path';
import type * as webpack from 'webpack';
import type {
  AnyAPIRequestGenerator,
  API,
  APIOptions,
  APIRequestGenerator,
  CompilerOptions,
  CreateSnapshotParams,
  Diagnostic,
  EmitOutput,
  ExecutedGeneratorsResults,
  ParsedCommandLine,
  Program,
  Project,
  ResolvedModule,
  Snapshot,
  SyntheticProjectId,
} from 'typescript/sync';
import type { StringLiteralLikeNode } from 'typescript/ast';

import * as constants from './constants';
import {
  buildTypeScriptErrors,
  getErrorModule,
  getPendingModuleKey,
  hasModuleErrorNaming,
  isModuleOfInstance,
  isRestoredModuleOfInstance,
  removeTSLoaderErrorsOfModules,
  reportTypeScriptErrors,
} from './diagnostics';
import type { ErrorFileNames, ModulesByFile } from './diagnostics';
import type {
  CachedFileLayer,
  ConfigOverrides,
  CreateFileSystemLayer,
  FileLayer,
  InputFiles,
  LoaderOptions,
  PendingTypeScriptDiagnostics,
  ProjectFiles,
  SourceFileNames,
  SyntheticProgram,
  TypeScriptInstance,
  TSInstance,
  ResolvedFilePathCache,
  FilePath,
} from './types';
import {
  addConfigDependency,
  getOrCreate,
  isInNodeModules,
  toAssetPath,
  toContentVersionTag,
  toForwardSlashPath,
  wasModuleBuilt,
} from './loaderUtils';

/**
 * TS5011: the files `tsc` would write share a folder below tsconfig.json's,
 * and `rootDir` is not set. Only a program of the whole project can say.
 */
const commonSourceDirectoryDiagnosticCode = 5011;

interface TypeScriptApiModule {
  API: new (options?: APIOptions) => API;
  all: TypeScriptInstance['all'];
  flattenDiagnosticMessage: TypeScriptInstance['flattenDiagnosticMessage'];
  sortAndDeduplicateDiagnostics: TypeScriptInstance['sortAndDeduplicateDiagnostics'];
  createFileSystemLayer: CreateFileSystemLayer;
}

export function createTypeScriptInstance(
  loaderOptions: LoaderOptions,
  configFilePath: string,
  useCaseSensitiveFileNames: boolean,
  resolvedFilePathCache: ResolvedFilePathCache,
  outputPath: string | undefined,
  inputFiles: InputFiles,
): TypeScriptInstance {
  const typeScriptApiModule = loadTypeScriptApiModule(loaderOptions.compiler);
  // No `fs` callbacks: the API reads disk directly, with webpack's content
  // layered on top per file (see layerFileContents). Case sensitivity is
  // passed explicitly so the API agrees with `resolvedFilePathCache`.
  const api = new typeScriptApiModule.API({ useCaseSensitiveFileNames });

  return {
    api,
    all: typeScriptApiModule.all,
    flattenDiagnosticMessage: typeScriptApiModule.flattenDiagnosticMessage,
    sortAndDeduplicateDiagnostics:
      typeScriptApiModule.sortAndDeduplicateDiagnostics,
    createFileSystemLayer: typeScriptApiModule.createFileSystemLayer,
    resolvedFilePathCache,
    configFilePath: path.resolve(configFilePath),
    configOverrides: getConfigOverrides(loaderOptions),
    useCaseSensitiveFileNames,
    outputPath,
    inputFiles,
    orphanRootFileNames: new Map(),
    recheckWithoutSnapshot: false,
    recheckEverything: false,
    unsentFileLayers: new Map(),
    unsentRemovedLayerPaths: new Map(),
    removedFileLayers: new Map(),
    removedWatchedFiles: new Set(),
    hiddenLayerPaths: new Set(),
    virtualResourcePaths: new Set(),
    everLayeredFiles: new Set(),
    filesSeenOnDisk: new Set(),
    dependencyVersionTags: new Map(),
    layeredFiles: new Map(),
    primaryProjectOpened: false,
    pendingInvalidation: true,
    directImportsCache: new Map(),
    filesWithMissingImports: new Set(),
    layerOnlyFileAdded: false,
    projectFilesCache: new Map(),
    changedFilesThisBuild: new Set(),
    watcherChangedFiles: undefined,
  };
}

function getConfigOverrides(
  loaderOptions: LoaderOptions,
): ConfigOverrides | undefined {
  const compilerOptions = loaderOptions.compilerOptions ?? {};
  return loaderOptions.context === undefined &&
    Object.keys(compilerOptions).length === 0
    ? undefined
    : { compilerOptions, context: loaderOptions.context };
}

/**
 * The project's config with the `compilerOptions` loader option merged over
 * tsconfig.json's own, and relative paths resolved against `context`.
 */
function parseConfigWithOverrides(
  typeScriptInstance: TypeScriptInstance,
  { compilerOptions, context }: ConfigOverrides,
): ParsedCommandLine {
  const { api, configFilePath } = typeScriptInstance;
  const { config, error } = api.readConfigFile(configFilePath);
  const rawConfig = (config ?? {}) as {
    compilerOptions?: Record<string, unknown>;
  };
  const parsedConfig = api.parseJsonConfigFileContent(
    {
      ...rawConfig,
      compilerOptions: { ...rawConfig.compilerOptions, ...compilerOptions },
    },
    // `configDirectory` also moves where a relative `extends` is resolved
    // from, so it's only used when `context` really is another directory.
    context === undefined ||
      path.normalize(context) === path.dirname(configFilePath)
      ? { configFileName: configFilePath }
      : { configDirectory: context },
  );
  return {
    ...parsedConfig,
    options: removeOrphanedOptions(parsedConfig.options, compilerOptions),
    ...(error ? { errors: [error] } : {}),
  };
}

/**
 * Each option with the options it needs at least one of (TS5051, TS5069).
 * Ordered so that an option dropped here is seen by the entries after it.
 */
const dependentOptions: readonly (readonly [string, ...string[]])[] = [
  ['declarationMap', 'declaration', 'composite'],
  ['declarationDir', 'declaration', 'composite'],
  ['emitDeclarationOnly', 'declaration', 'composite'],
  ['inlineSources', 'sourceMap', 'inlineSourceMap'],
  ['sourceRoot', 'sourceMap', 'inlineSourceMap'],
  ['mapRoot', 'sourceMap', 'declarationMap'],
];

/**
 * When the `compilerOptions` loader option names an option and leaves it
 * off, the options that then have nothing they need are dropped with it, so
 * one override is enough. An option the override sets itself is kept, and
 * so errors if it lacks what it needs.
 */
function removeOrphanedOptions(
  options: CompilerOptions,
  overrides: Record<string, unknown>,
): CompilerOptions {
  const remaining: Record<string, unknown> = { ...options };
  // The options the override is responsible for being off: the ones it
  // names, and each one dropped here because of them.
  const turnedOff = new Set(Object.keys(overrides));
  for (const [dependentOption, ...neededOptions] of dependentOptions) {
    if (
      !(dependentOption in overrides) &&
      neededOptions.some(option => turnedOff.has(option)) &&
      !neededOptions.some(option => remaining[option])
    ) {
      // Only an option that was set carries the chain on: an unset one
      // wasn't turned off by anything.
      if (dependentOption in remaining) {
        turnedOff.add(dependentOption);
      }
      delete remaining[dependentOption];
    }
  }
  return remaining;
}

function parseProjectConfig(
  typeScriptInstance: TypeScriptInstance,
): ParsedCommandLine {
  return (
    getOverriddenConfig(typeScriptInstance) ??
    typeScriptInstance.api.parseConfigFile(typeScriptInstance.configFilePath)
  );
}

/** `undefined` unless `compilerOptions` or `context` is set. */
function getOverriddenConfig(
  typeScriptInstance: TypeScriptInstance,
): ParsedCommandLine | undefined {
  if (typeScriptInstance.configOverrides === undefined) {
    return undefined;
  }
  typeScriptInstance.overriddenConfig ??= parseConfigWithOverrides(
    typeScriptInstance,
    typeScriptInstance.configOverrides,
  );
  return typeScriptInstance.overriddenConfig;
}

/**
 * A dead `tsgo` process fails every later call, so this replaces it with a
 * new one, which starts with a full rescan. Returns whether it did.
 */
export function restartTypeScriptApiIfDead(instance: TSInstance): boolean {
  try {
    // Needs no project or file, so it only throws if the process is gone.
    instance.typeScriptApiInstance.api.transpileModule('', {});
    return false;
  } catch {
    replaceTypeScriptApi(instance, true);
    return true;
  }
}

/**
 * webpack 4 never says which files were removed, and once the process has
 * been sent a layer for a file, nothing the API offers makes it see that the
 * file has gone and still notice if it comes back. So when a rebuild finds
 * one gone, the process is replaced: the new one reads the disk as it is.
 */
function restartTypeScriptApiIfLayeredFileIsGone(instance: TSInstance) {
  const typeScriptInstance = instance.typeScriptApiInstance;
  if (!typeScriptInstance.pendingInvalidation) {
    return;
  }
  if (typeScriptInstance.snapshot === undefined) {
    // Nothing has been sent yet: enough not to send it.
    forgetMissingFileLayers(typeScriptInstance);
    return;
  }
  const { layeredFiles, inputFiles } = typeScriptInstance;
  if (
    [...layeredFiles.values()].some(layeredFile =>
      isMissing(inputFiles, layeredFile),
    )
  ) {
    replaceTypeScriptApi(instance, false);
  }
}

/** Returns whether it closed: `close()` throws once the process is gone. */
function closeTypeScriptApi({ api }: TypeScriptInstance): boolean {
  try {
    api.close();
    return true;
  } catch {
    return false;
  }
}

/**
 * Ends the process because the compiler it works for is done with it:
 * webpack closed the compiler, or a child compiler's compilation is over.
 * Returns whether it closed.
 */
export function closeTypeScriptApiWithCompiler(
  typeScriptInstance: TypeScriptInstance,
): boolean {
  typeScriptInstance.closedWithCompiler = true;
  return closeTypeScriptApi(typeScriptInstance);
}

/**
 * webpack lets a compiler build again after it was closed, and a plugin can
 * run a child compiler more than once. Nothing watched the files in between,
 * so the new process checks every file again, as one that replaces a dead
 * process does.
 */
export function reopenTypeScriptApiClosedWithCompiler(instance: TSInstance) {
  if (instance.typeScriptApiInstance.closedWithCompiler) {
    replaceTypeScriptApi(instance, true);
  }
}

function replaceTypeScriptApi(instance: TSInstance, afterDeath: boolean) {
  const previous = instance.typeScriptApiInstance;
  closeTypeScriptApi(previous);
  // A dead process may be why a removal was never passed on.
  forgetRemovedFileLayers(previous, previous.pendingRemovedFiles);
  forgetMissingFileLayers(previous);
  // The new process has none of the layers the old one was sent. It reads
  // every other file from disk.
  const unsentFileLayers = new Map(
    [...previous.layeredFiles].filter(
      ([layerKey, layeredFile]) =>
        layeredFile.differsFromDisk || previous.unsentFileLayers.has(layerKey),
    ),
  );
  instance.typeScriptApiInstance = {
    ...createTypeScriptInstance(
      instance.loaderOptions,
      previous.configFilePath,
      previous.useCaseSensitiveFileNames,
      previous.resolvedFilePathCache,
      previous.outputPath,
      previous.inputFiles,
    ),
    // Their dependants still need the end-of-build recheck.
    changedFilesThisBuild: previous.changedFilesThisBuild,
    recheckWithoutSnapshot:
      previous.snapshot !== undefined || previous.recheckWithoutSnapshot,
    recheckEverything: afterDeath || previous.recheckEverything,
    // The synthetic program is made again from these, by the next orphan
    // file compiled or by the end-of-build recheck. The roots that are gone,
    // which would be errors in it, were dropped above.
    orphanRootFileNames: previous.orphanRootFileNames,
    unsentFileLayers,
    layeredFiles: new Map(unsentFileLayers),
    everLayeredFiles: new Set(unsentFileLayers.keys()),
    virtualResourcePaths: previous.virtualResourcePaths,
    removedWatchedFiles: previous.removedWatchedFiles,
  };
}

interface TypeScriptEmit {
  outputText: string | undefined;
  sourceMapText: string | undefined;
  /** Set, with nothing emitted, when the tsconfig is broken. */
  configParseErrorMessage: string | undefined;
}

export function getTypeScriptEmit(
  fileName: string,
  contents: string,
  instance: TSInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
): TypeScriptEmit {
  // `apiFileName` for API calls; `fileName` for anything shown to webpack/the user.
  const blockName = getVueBlockName(loaderContext.resourceQuery);
  const defaultApiFileName = toApiFacingFileName(fileName, blockName);

  if (instance.loaderOptions.transpileOnly) {
    return getTranspileOnlyEmit(
      fileName,
      defaultApiFileName,
      blockName !== undefined,
      contents,
      instance,
      loaderContext,
    );
  }

  restartTypeScriptApiIfLayeredFileIsGone(instance);
  const typeScriptInstance = instance.typeScriptApiInstance;
  const moduleFile = getModuleFile(
    instance,
    fileName,
    loaderContext.resourcePath,
    blockName,
    loaderContext.resource,
  );
  const { apiFileName, filePath } = moduleFile;
  const overriddenConfig = getOverriddenConfig(typeScriptInstance);
  if (cannotBeUsed(overriddenConfig)) {
    return failWithConfigErrors(
      instance,
      loaderContext,
      overriddenConfig.errors,
      apiFileName,
    );
  }
  const { snapshot, syntheticProgramId } = prepareSnapshotForFile(
    typeScriptInstance,
    moduleFile,
    contents,
  );

  // Prefer the project ts-loader explicitly resolved over the API's own
  // nearest-tsconfig auto-discovery, which can pick an unrelated
  // tsconfig.json that happens to sit closer to `fileName` on disk.
  const configuredProject = syntheticProgramId
    ? snapshot.getProject(syntheticProgramId)
    : getPrimaryProject(typeScriptInstance, snapshot);
  // A configured project that failed to parse is a hard failure to surface
  // as it is, not a reason to fall back to another project that happens to
  // resolve `fileName`.
  const project =
    configuredProject !== undefined &&
    (getConfigFileParsingDiagnostics(configuredProject.program).length > 0 ||
      configuredProject.program.getSourceFile(apiFileName))
      ? configuredProject
      : (snapshot.getDefaultProjectForFile(apiFileName) ?? configuredProject);

  if (!project) {
    throw new Error(`TypeScript could not resolve a project for ${fileName}.`);
  }

  const program = project.program;

  const configFileParsingDiagnostics = getConfigFileParsingDiagnostics(program);
  if (configFileParsingDiagnostics.length > 0) {
    return failWithConfigErrors(
      instance,
      loaderContext,
      configFileParsingDiagnostics,
      apiFileName,
    );
  }

  const [
    syntacticDiagnostics,
    emitResult,
    semanticDiagnostics,
    resolvedModules,
  ] = typeScriptInstance.api.batch(
    program.getSyntacticDiagnostics.gen(apiFileName),
    program.getJavaScriptEmit.gen([apiFileName]),
    program.getSemanticDiagnostics.gen(apiFileName),
    resolveImports(typeScriptInstance, program, apiFileName),
  );
  const diagnostics = [
    ...syntacticDiagnostics,
    ...emitResult.diagnostics,
    ...semanticDiagnostics,
  ];

  recordMissingImports(typeScriptInstance, filePath, diagnostics);

  // A synthetic program has no config files of its own - it's built from
  // the primary project's, which are what can invalidate it.
  const configFileNames = getConfigFileNames(
    (syntheticProgramId
      ? getPrimaryProgram(typeScriptInstance, snapshot)
      : undefined) ?? program,
  );
  typeScriptInstance.configFileNames = configFileNames;
  registerTypeScriptDependencies(
    loaderContext,
    program,
    apiFileName,
    resolvedModules,
    // Keys the per-project cache - see getProjectFiles.
    syntheticProgramId ?? typeScriptInstance.configFilePath,
    configFileNames,
    instance,
  );
  keepFileLayerWithModule(typeScriptInstance, loaderContext, filePath, {
    fileName,
    resourcePath: loaderContext.resourcePath,
    blockName,
    contents,
    directImports: typeScriptInstance.filesWithMissingImports.has(filePath)
      ? undefined
      : typeScriptInstance.directImportsCache.get(filePath),
  });

  // Reported at the end of the build - see reportPendingTypeScriptDiagnostics.
  // Under TypeScript's name for the file, which is the one the end-of-build
  // recheck knows: under webpack's, the recheck took a file whose two names
  // differ as never checked, and reported its errors a second time.
  instance.pendingDiagnostics.set(filePath, {
    fileName,
    resource: loaderContext.resource,
    errors: buildTypeScriptErrors(
      instance,
      diagnostics,
      // webpack's own, as the end-of-build recheck gives the error formatter
      // (and classic ts-loader did): either can be what checks a file.
      loaderContext.rootContext,
      loaderContext._module,
      { displayFileName: fileName },
    ),
  });

  typeScriptInstance.changedFilesThisBuild.add(apiFileName);

  return {
    ...getOutputAndSourceMapFromTypeScriptEmit(emitResult),
    configParseErrorMessage: undefined,
  };
}

/**
 * Program-less single-file transforms, which need only the project's
 * compiler options.
 */
function getTranspileOnlyEmit(
  fileName: string,
  apiFileName: string,
  isBlock: boolean,
  contents: string,
  instance: TSInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
): TypeScriptEmit {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const config = getTranspileConfig(typeScriptInstance);

  if (config.errors.length > 0) {
    return failWithConfigErrors(instance, loaderContext, config.errors);
  }

  const transpileOptions = {
    compilerOptions: config.options,
    // Used verbatim in the transpile calls' own virtual filesystem; an
    // OS-native path panics there on Windows ("mixed posix and windows paths").
    fileName: toForwardSlashPath(apiFileName),
    reportDiagnostics: true,
  };
  const { outputText, sourceMapText, diagnostics } =
    typeScriptInstance.api.transpileModule(contents, transpileOptions);

  reportTranspileDiagnostics(instance, loaderContext, fileName, diagnostics);

  // A block is a part of a file whose script has the declarations, and
  // would be emitted to the same path as them.
  if (
    !isBlock &&
    (config.options.declaration || config.options.composite) &&
    config.options.isolatedDeclarations
  ) {
    emitTranspileOnlyDeclarationFile(
      instance,
      loaderContext,
      fileName,
      contents,
      transpileOptions,
    );
  }

  return { outputText, sourceMapText, configParseErrorMessage: undefined };
}

/**
 * Reports a single-file transform's diagnostics, without those it gives for
 * the project. It repeats the project's option errors for every file;
 * they're reported once per build, by recordProgramDiagnostics. And its
 * TS5011 is worked out from the one file it was given.
 *
 * No type-check to wait for, so reported immediately, matching classic.
 */
function reportTranspileDiagnostics(
  instance: TSInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  fileName: string,
  diagnostics: readonly Diagnostic[] = [],
) {
  const configDiagnostics =
    instance.typeScriptApiInstance.transpileConfigDiagnostics ?? [];
  const fileDiagnostics = diagnostics.filter(
    diagnostic =>
      diagnostic.fileName !== undefined ||
      (diagnostic.code !== commonSourceDirectoryDiagnosticCode &&
        !configDiagnostics.some(
          configDiagnostic =>
            configDiagnostic.code === diagnostic.code &&
            configDiagnostic.text === diagnostic.text,
        )),
  );
  reportLoaderErrors(instance, loaderContext, fileDiagnostics, {
    displayFileName: fileName,
  });
}

/** Puts the errors of a loader call on its module at once. */
function reportLoaderErrors(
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

function getTranspileConfig(
  typeScriptInstance: TypeScriptInstance,
): ParsedCommandLine {
  if (
    typeScriptInstance.transpileConfig === undefined ||
    hasPendingChanges(typeScriptInstance)
  ) {
    const config = parseProjectConfig(typeScriptInstance);
    typeScriptInstance.transpileConfig = config;
    if (config.errors.length === 0) {
      // Match classic transpileOnly's empty program unless root files are
      // required for emit-path diagnostics such as TS5055 and TS6059.
      const rootFiles = requiresRootFileDiagnostics(config)
        ? config.fileNames
        : [];
      const compilerOptions =
        rootFiles.length === 0
          ? config.options
          : { ...config.options, noCheck: true, noResolve: true };
      const program = typeScriptInstance.api.createProgram(
        rootFiles,
        compilerOptions,
        { configFileParsingDiagnostics: config.errors },
      );
      typeScriptInstance.transpileConfigDiagnostics = program
        .getProgramDiagnostics()
        .filter(
          diagnostic => diagnostic.code !== commonSourceDirectoryDiagnosticCode,
        );
      program.dispose();
    } else {
      typeScriptInstance.transpileConfigDiagnostics = [];
    }
    clearPendingChanges(typeScriptInstance);
  }
  return typeScriptInstance.transpileConfig;
}

/** Whether webpack has reported changes that no compile has taken up yet. */
function hasPendingChanges(typeScriptInstance: TypeScriptInstance): boolean {
  return (
    typeScriptInstance.pendingInvalidation ||
    typeScriptInstance.pendingChangedFiles !== undefined ||
    typeScriptInstance.pendingRemovedFiles !== undefined
  );
}

function clearPendingChanges(typeScriptInstance: TypeScriptInstance) {
  typeScriptInstance.pendingInvalidation = false;
  typeScriptInstance.pendingChangedFiles = undefined;
  typeScriptInstance.pendingRemovedFiles = undefined;
}

/**
 * Takes in what webpack says has changed since the last build, so that the
 * first compile of the build that is starting can act on it (see
 * `pendingInvalidation` and `pendingChangedFiles` in types.ts). Called once
 * per build, before any file is compiled. With neither set, webpack doesn't
 * say what changed, and everything may have.
 */
export function recordChangesSinceLastBuild(
  typeScriptInstance: TypeScriptInstance,
  modifiedFiles: ReadonlySet<string> | undefined,
  removedFiles: ReadonlySet<string> | undefined,
) {
  typeScriptInstance.overriddenConfig = undefined;
  if (modifiedFiles === undefined && removedFiles === undefined) {
    typeScriptInstance.pendingInvalidation = true;
    typeScriptInstance.watcherChangedFiles = undefined;
    typeScriptInstance.filesSeenOnDisk.clear();
    typeScriptInstance.dependencyVersionTags.clear();
    return;
  }
  const { resolvedFilePathCache, removedWatchedFiles } = typeScriptInstance;
  const modifiedFileNames = [...(modifiedFiles ?? [])];
  for (const fileName of [...modifiedFileNames, ...(removedFiles ?? [])]) {
    const filePath = resolvedFilePathCache(fileName);
    typeScriptInstance.filesSeenOnDisk.delete(filePath);
    typeScriptInstance.dependencyVersionTags.delete(filePath);
  }
  const removedFileNames = [...(removedFiles ?? [])].filter(
    fileName => !isVirtualFileStillThere(typeScriptInstance, fileName),
  );
  // Merged into, not replacing, anything still unconsumed: a rebuild that
  // compiles nothing through ts-loader (e.g. one that only deletes a file)
  // never reaches updateSnapshot, and its changes would otherwise never
  // reach the API. A file's latest change wins.
  const changedFiles = new Set([
    ...(typeScriptInstance.pendingChangedFiles ?? []),
    ...modifiedFileNames,
  ]);
  const pendingRemovedFiles = new Set([
    ...(typeScriptInstance.pendingRemovedFiles ?? []),
    ...removedFileNames,
  ]);
  for (const fileName of modifiedFileNames) {
    pendingRemovedFiles.delete(fileName);
  }
  for (const fileName of removedFileNames) {
    changedFiles.delete(fileName);
    if (isKnownProjectFile(typeScriptInstance, fileName)) {
      removedWatchedFiles.add(fileName);
    }
  }
  for (const fileName of modifiedFileNames) {
    removedWatchedFiles.delete(fileName);
  }
  typeScriptInstance.pendingChangedFiles = changedFiles;
  typeScriptInstance.pendingRemovedFiles = pendingRemovedFiles;
  // Left `undefined` if a full recheck is still owed from an earlier build.
  const { watcherChangedFiles } = typeScriptInstance;
  if (watcherChangedFiles) {
    for (const fileName of [...modifiedFileNames, ...removedFileNames]) {
      watcherChangedFiles.add(fileName);
    }
  }
}

/**
 * The watcher looks at the disk, so it reports a file that only webpack's
 * input file system holds (a virtual module) as removed. It isn't, and it
 * hasn't changed either: webpack rebuilds it if it has. Only files known to
 * be virtual from their compile are asked about, and one that has gone is
 * no longer known as one.
 */
function isVirtualFileStillThere(
  typeScriptInstance: TypeScriptInstance,
  fileName: string,
): boolean {
  const { virtualResourcePaths, inputFiles } = typeScriptInstance;
  const resourceKey = typeScriptInstance.resolvedFilePathCache(fileName);
  if (!virtualResourcePaths.has(resourceKey)) {
    return false;
  }
  if (inputFiles.isFileNow(fileName) !== false) {
    return true;
  }
  virtualResourcePaths.delete(resourceKey);
  return false;
}

function requiresRootFileDiagnostics(config: ParsedCommandLine): boolean {
  if (config.options.allowJs) {
    return true;
  }
  const { rootDir } = config.options;
  return (
    !!rootDir &&
    config.fileNames.some(fileName => !isInDirectory(rootDir, fileName))
  );
}

/**
 * Reports a broken tsconfig's diagnostics - a hard failure, as in classic
 * ts-loader. The "Module build failed" message is returned, not thrown - see
 * `loader` in index.ts.
 *
 * They go on the module at once, and the errors stored for the file
 * (`apiFileName`, when type checking) go: they are of an earlier build, and
 * reporting them would take these off the compilation (see
 * removeCompilationTSLoaderErrors).
 */
function failWithConfigErrors(
  instance: TSInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  configFileParsingDiagnostics: readonly Diagnostic[],
  apiFileName?: string,
): TypeScriptEmit {
  if (apiFileName !== undefined) {
    instance.pendingDiagnostics.delete(
      instance.resolvedFilePathCache(apiFileName),
    );
  }
  reportLoaderErrors(instance, loaderContext, configFileParsingDiagnostics, {
    fallbackFile: instance.typeScriptApiInstance.configFilePath,
  });

  return {
    outputText: undefined,
    sourceMapText: undefined,
    configParseErrorMessage: instance.colors.red(
      'error while parsing tsconfig.json',
    ),
  };
}

/**
 * transpileDeclaration returns raw text, not a named output file, so the
 * output path is computed here, and the file is emitted directly.
 */
function emitTranspileOnlyDeclarationFile(
  instance: TSInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  fileName: string,
  contents: string,
  transpileOptions: {
    compilerOptions: CompilerOptions;
    fileName: string;
    reportDiagnostics: boolean;
  },
) {
  const { outputText, sourceMapText, diagnostics } =
    instance.typeScriptApiInstance.api.transpileDeclaration(
      contents,
      transpileOptions,
    );

  reportTranspileDiagnostics(instance, loaderContext, fileName, diagnostics);

  const outputPath = loaderContext._compilation?.compiler.outputPath;
  if (outputPath === undefined) {
    return;
  }

  const assetPath = toAssetPath(
    outputPath,
    computeDeclarationFilePath(fileName, transpileOptions.compilerOptions),
  );

  loaderContext.emitFile(assetPath, outputText);

  if (sourceMapText !== undefined) {
    loaderContext.emitFile(`${assetPath}.map`, sourceMapText);
  }
}

/** `.ts`/`.tsx` -> `.d.ts`, `.mts`/`.cts` -> `.d.mts`/`.d.cts`, as TypeScript does. */
function toDeclarationFileName(fileName: string): string {
  const match = /\.(?:([mc])ts|tsx?)$/i.exec(fileName);

  return match
    ? `${fileName.slice(0, match.index)}.d.${(match[1] ?? '').toLowerCase()}ts`
    : `${fileName}.d.ts`;
}

/**
 * Remaps a declaration file into `declarationDir`/`outDir`, as
 * `program.getDeclarationEmit` does. With no `rootDir`, TypeScript takes the
 * folder of tsconfig.json as the root, and leaves a file outside the root
 * beside its source.
 *
 * Options parsed against the `context` loader option name no tsconfig.json.
 * The root is then the folder the project's files share, which a single-file
 * transform can't know, so the file stays beside its source there too.
 */
function computeDeclarationFilePath(
  fileName: string,
  compilerOptions: CompilerOptions,
): string {
  const declarationFileName = toDeclarationFileName(fileName);
  const outDirLikeOption =
    compilerOptions.declarationDir ?? compilerOptions.outDir;
  const { configFilePath } = compilerOptions as { configFilePath?: string };
  const rootDir =
    compilerOptions.rootDir ??
    (configFilePath === undefined ? undefined : path.dirname(configFilePath));

  if (!outDirLikeOption || !rootDir || !isInDirectory(rootDir, fileName)) {
    return declarationFileName;
  }

  return path.join(
    outDirLikeOption,
    path.relative(rootDir, declarationFileName),
  );
}

function loadTypeScriptApiModule(compilerPackage: string): TypeScriptApiModule {
  let specifier = `${compilerPackage}/sync`;

  // Loaded here, not by a top-level import: on a Node.js or TypeScript that
  // can't load them, that would fail before the errors below could explain.
  try {
    const {
      API,
      all,
      flattenDiagnosticMessage,
      sortAndDeduplicateDiagnostics,
    } = require(specifier) as TypeScriptApiModule;
    specifier = `${compilerPackage}/fs`;
    const { createFileSystemLayer } = require(specifier) as TypeScriptApiModule;
    return {
      API,
      all,
      flattenDiagnosticMessage,
      sortAndDeduplicateDiagnostics,
      createFileSystemLayer,
    };
  } catch (error) {
    const loadError = `Could not load the TypeScript API from "${specifier}": ${
      error instanceof Error ? error.message : String(error)
    }`;
    // `typescript/sync` is an ES module, which Node.js before 22.12 can't
    // `require`. Whatever the error there, the fix is a newer Node.js.
    const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
    const version = getCompilerVersion(compilerPackage);
    if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 12)) {
      // Said together, or the second is only learnt after fixing the first.
      const typeScriptHint =
        version === undefined
          ? ` It also needs TypeScript 7.1 or later, and "${compilerPackage}" could not be found.`
          : isTypeScript71OrLater(version)
            ? ''
            : ` It also needs TypeScript 7.1 or later; "${compilerPackage}" is version ${version}. For earlier versions of TypeScript, use ts-loader 9.`;
      throw new Error(
        `ts-loader needs Node.js 22.12 or later; this is Node.js ${
          process.versions.node
        }.${typeScriptHint}${EOL}${loadError}`,
      );
    }
    // A new enough compiler failed to load for some other reason.
    throw new Error(
      version !== undefined && isTypeScript71OrLater(version)
        ? loadError
        : `ts-loader needs TypeScript 7.1 or later; "${compilerPackage}" ${
            version === undefined
              ? 'could not be loaded'
              : `is version ${version}`
          }. For earlier versions of TypeScript, use ts-loader 9.${
            EOL
          }${loadError}`,
    );
  }
}

/** `undefined` if it isn't installed, or its `exports` hide package.json. */
function getCompilerVersion(compilerPackage: string): string | undefined {
  try {
    return (require(`${compilerPackage}/package.json`) as { version?: string })
      .version;
  } catch {
    return undefined;
  }
}

function isTypeScript71OrLater(version: string): boolean {
  const [major, minor] = version.split('.').map(Number);
  return major > 7 || (major === 7 && minor >= 1);
}

type SnapshotChanges = Pick<
  CreateSnapshotParams,
  'openProjects' | 'createPrograms' | 'reconfigurePrograms' | 'ensurePrograms'
>;

function updateSnapshot(
  typeScriptInstance: TypeScriptInstance,
  fileName: string,
  changes?: SnapshotChanges,
  // Only from the end-of-build recheck: files compiled this build, for the
  // API to re-read.
  changedFileNames?: ReadonlySet<string>,
) {
  const {
    pendingInvalidation,
    pendingChangedFiles: changedFiles,
    pendingRemovedFiles: removedFiles,
    directImportsCache,
  } = typeScriptInstance;
  // What the API re-reads: everything (`pendingInvalidation`), else webpack's
  // watcher list (`pendingChangedFiles`/`pendingRemovedFiles`), else
  // `changedFileNames`.
  const toApiFacingFileNames =
    changedFiles || removedFiles
      ? makeApiFacingFileNamesLookup(typeScriptInstance)
      : undefined;
  // Only the first snapshot update of a rebuild has pending changes, and so
  // anything to compare with the file list.
  const knownFilePaths = changedFiles
    ? getLastKnownProjectFiles(typeScriptInstance)?.sourceFileNames.filePaths
    : undefined;
  const createdFiles = findCreatedFiles(typeScriptInstance, knownFilePaths);
  // A newly included file needs the full rescan: naming it as created adds
  // it to the project on Linux, but was seen to do nothing on Windows.
  const newlyIncludedFileNames = findNewlyIncludedFileNames(
    typeScriptInstance,
    knownFilePaths,
  );
  const rescan = pendingInvalidation || newlyIncludedFileNames.length > 0;
  const fileNotifications = rescan
    ? ({ invalidateAll: true } as const)
    : toApiFacingFileNames
      ? {
          changed: [
            ...[...(changedFiles ?? [])]
              .filter(changedFile => !createdFiles.has(changedFile))
              .flatMap(toApiFacingFileNames),
            // The config files are build dependencies, which webpack's
            // watcher doesn't report, so the API would never re-read them.
            // Naming an unchanged file costs nothing measurable.
            // `configFileNames` is unset until a build gets past parsing the
            // config, so the root config is always named too.
            ...new Set(
              [
                typeScriptInstance.configFilePath,
                ...(typeScriptInstance.configFileNames ?? []),
              ].map(configFileName => path.resolve(configFileName)),
            ),
          ],
          created: mapApiFacingFileNames(createdFiles, toApiFacingFileNames),
          deleted: mapApiFacingFileNames(removedFiles, toApiFacingFileNames),
        }
      : changedFileNames && changedFileNames.size > 0
        ? {
            changed: [...changedFileNames].map(changedFileName =>
              path.resolve(changedFileName),
            ),
          }
        : undefined;
  // directImportsCache: a full rescan could change any file, and a created
  // file can satisfy imports that previously failed to resolve, so clear it
  // all. Otherwise only the listed files' own entries can be stale (for
  // `changedFileNames` they were already rewritten by their own compile -
  // see registerResolvedImportDependencies).
  if (rescan || createdFiles.size > 0) {
    directImportsCache.clear();
  } else if (toApiFacingFileNames) {
    for (const rawFileName of [
      ...(changedFiles ?? []),
      ...(removedFiles ?? []),
    ]) {
      for (const apiFileName of toApiFacingFileNames(rawFileName)) {
        directImportsCache.delete(
          typeScriptInstance.resolvedFilePathCache(apiFileName),
        );
      }
    }
  }
  clearPendingChanges(typeScriptInstance);
  forgetRemovedFileLayers(typeScriptInstance, removedFiles, fileName);
  const deletedFileNames =
    rescan && toApiFacingFileNames && typeScriptInstance.snapshot !== undefined
      ? mapApiFacingFileNames(removedFiles, toApiFacingFileNames)
      : undefined;
  if (deletedFileNames !== undefined && deletedFileNames.length > 0) {
    // A rescan alone leaves a removed file in the list of those the config's
    // `include` matched, to be reported as not found (TS6053) on every build
    // after. In an update of their own, as the rescan ignores them in its.
    replaceSnapshot(
      typeScriptInstance,
      { fileNotifications: { deleted: deletedFileNames } },
      false,
    );
  }
  return replaceSnapshot(
    typeScriptInstance,
    {
      ...changes,
      // No `openFiles`: opening a file also loads the nearest tsconfig.json
      // that includes it, a second project when `configFile` names another.
      fileNotifications,
    },
    // Not in the update that tells the API of the removals: hidden in that
    // same update, a file the config's `include` matched was reported as not
    // found (TS6053) for one build.
    removedFiles === undefined || removedFiles.size === 0,
  );
}

/**
 * Replaces the snapshot with an update of it that also carries the layers
 * not sent yet. The API keeps no "latest snapshot" of its own, so each one
 * must be built via `update` on the previous to keep its cache
 * (https://github.com/microsoft/TypeScript/pull/64204).
 */
function replaceSnapshot(
  typeScriptInstance: TypeScriptInstance,
  params: Omit<CreateSnapshotParams, 'fileSystem'>,
  hideRemovedLayers = true,
): Snapshot {
  const {
    api,
    createFileSystemLayer,
    snapshot: previousSnapshot,
    unsentFileLayers,
    unsentRemovedLayerPaths,
  } = typeScriptInstance;
  const removedPaths = hideRemovedLayers
    ? [...unsentRemovedLayerPaths.values()]
    : [];
  const paramsWithLayers: CreateSnapshotParams = {
    ...params,
    fileSystem:
      unsentFileLayers.size === 0 && removedPaths.length === 0
        ? undefined
        : createFileSystemLayer(
            [...unsentFileLayers.values()].map(
              ({ fileName, contents }): [string, string] => [
                fileName,
                contents,
              ],
            ),
            removedPaths.length === 0 ? undefined : { removedPaths },
          ),
  };
  const snapshot = previousSnapshot
    ? previousSnapshot.update(paramsWithLayers)
    : api.createSnapshot(paramsWithLayers);

  // Only now: a failed update must leave them owed.
  unsentFileLayers.clear();
  if (hideRemovedLayers) {
    unsentRemovedLayerPaths.clear();
    for (const removedPath of removedPaths) {
      typeScriptInstance.hiddenLayerPaths.add(removedPath);
    }
  }
  typeScriptInstance.snapshot = snapshot;
  previousSnapshot?.dispose();

  return snapshot;
}

/**
 * The TypeScript/JavaScript files in `pendingChangedFiles` that the primary
 * program didn't contain when its file list was last read - created, or
 * restored after a deletion, rather than edited, since webpack's watcher
 * reports both as modified.
 */
function findCreatedFiles(
  typeScriptInstance: TypeScriptInstance,
  knownFilePaths: ReadonlySet<FilePath> | undefined,
): ReadonlySet<string> {
  const changedFiles = typeScriptInstance.pendingChangedFiles;
  if (!changedFiles || !knownFilePaths) {
    return new Set();
  }
  return new Set(
    [...changedFiles].filter(
      fileName =>
        constants.tsTsxJsJsxRegex.test(fileName) &&
        !knownFilePaths.has(
          typeScriptInstance.resolvedFilePathCache(
            toApiFacingFileName(fileName),
          ),
        ),
    ),
  );
}

/**
 * The files the config includes that the primary program didn't contain
 * when its file list was last read. Nothing watches a file that webpack
 * doesn't bundle until it's in the program, so the watcher can't report its
 * creation, and the API doesn't look for new files by itself.
 */
function findNewlyIncludedFileNames(
  typeScriptInstance: TypeScriptInstance,
  knownFilePaths: ReadonlySet<FilePath> | undefined,
): string[] {
  if (!knownFilePaths) {
    return [];
  }
  // With config overrides the config has been parsed for this build anyway.
  if (
    typeScriptInstance.configOverrides === undefined &&
    !haveProjectDirectoriesChanged(typeScriptInstance)
  ) {
    return [];
  }
  return parseProjectConfig(typeScriptInstance).fileNames.filter(
    fileName =>
      !knownFilePaths.has(typeScriptInstance.resolvedFilePathCache(fileName)) &&
      // A `files` entry that doesn't exist can never join the program, and
      // would otherwise force the rescan on every rebuild.
      fs.existsSync(fileName),
  );
}

/**
 * Whether a file may have been created since the last call: creating one
 * changes its directory's modified time, and a stat per directory is cheaper
 * than parsing the config to look for new files.
 *
 * Every directory under the config file's is watched, since `include` can
 * match one that holds no project file yet. Where that can't cover every
 * place a file could appear, this always answers yes.
 */
function haveProjectDirectoriesChanged(
  typeScriptInstance: TypeScriptInstance,
): boolean {
  const projectFileNames =
    getLastKnownProjectFiles(typeScriptInstance)?.fileNames;
  if (!projectFileNames) {
    return true;
  }
  const configDirectory = path.dirname(typeScriptInstance.configFilePath);
  let directories = typeScriptInstance.projectDirectories;
  if (directories?.fileNames !== projectFileNames) {
    // The first check, or files came or went: decide again whether the
    // config's directory covers the project.
    const covered = isCoveredByDirectory(configDirectory, projectFileNames);
    // webpack's output directory gains files on rebuilds, which would mean a
    // parse each time; it's left out unless the project has files in it.
    const { outputPath } = typeScriptInstance;
    const skippedDirectory =
      outputPath !== undefined &&
      !projectFileNames.some(fileName => isInDirectory(outputPath, fileName))
        ? outputPath
        : undefined;
    const unwatchable = directories?.unwatchable ?? false;
    const keptTimes =
      covered &&
      !unwatchable &&
      directories?.skippedDirectory === skippedDirectory
        ? directories?.modifiedTimes
        : undefined;
    directories = {
      fileNames: projectFileNames,
      modifiedTimes: keptTimes,
      skippedDirectory,
      unwatchable,
    };
    typeScriptInstance.projectDirectories = directories;
    if (keptTimes === undefined) {
      if (covered && !unwatchable) {
        const walkedTimes = new Map<string, number>();
        if (addDirectoryTree(configDirectory, walkedTimes, skippedDirectory)) {
          directories.modifiedTimes = walkedTimes;
        } else {
          directories.unwatchable = true;
        }
      }
      return true;
    }
  }
  const { modifiedTimes } = directories;
  if (modifiedTimes === undefined) {
    return true;
  }
  let changed = false;
  // Directories added along the way are visited too, and are up to date.
  for (const [directory, previousModifiedTime] of modifiedTimes) {
    const modifiedTime = getModifiedTime(directory);
    if (modifiedTime === previousModifiedTime) {
      continue;
    }
    changed = true;
    // A new directory always changes its parent's time, so listing the
    // changed ones again keeps the tree complete.
    if (modifiedTime === -1) {
      modifiedTimes.delete(directory);
    } else if (
      !addDirectoryTree(directory, modifiedTimes, directories.skippedDirectory)
    ) {
      directories.modifiedTimes = undefined;
      directories.unwatchable = true;
      return true;
    }
  }
  return changed;
}

/** Beyond this many directories a stat of each is no longer a clear win. */
const maxWatchedDirectories = 5000;

/**
 * Whether every place a new project file could appear is in the tree that
 * addDirectoryTree walks from `directory`.
 */
function isCoveredByDirectory(
  directory: string,
  projectFileNames: readonly string[],
): boolean {
  return projectFileNames.every(
    fileName =>
      isInDirectory(directory, fileName) &&
      !path
        .relative(directory, path.resolve(fileName))
        .split(path.sep)
        .some(isSkippedDirectoryName),
  );
}

function isInDirectory(directory: string, fileName: string): boolean {
  const relativePath = path.relative(directory, path.resolve(fileName));
  return (
    relativePath !== '..' &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
}

function isSkippedDirectoryName(name: string): boolean {
  return name === 'node_modules' || name === '.git';
}

/**
 * Records the modified time of `directory` and of every directory under it
 * that isn't recorded yet, leaving out `skippedDirectory`. Returns false if
 * the tree can't be watched: it is too large, or holds a link to a directory,
 * whose contents this won't see. The caller doesn't try again after that: a
 * walk that fails is a walk of most of the tree.
 */
function addDirectoryTree(
  directory: string,
  modifiedTimes: Map<string, number>,
  skippedDirectory: string | undefined,
): boolean {
  modifiedTimes.set(directory, getModifiedTime(directory));
  if (modifiedTimes.size > maxWatchedDirectories) {
    return false;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    // gone since it was listed; its parent's time has changed too
    return true;
  }
  for (const entry of entries) {
    const child = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      if (isDirectory(child)) {
        return false;
      }
    } else if (
      entry.isDirectory() &&
      !isSkippedDirectoryName(entry.name) &&
      !modifiedTimes.has(child) &&
      (skippedDirectory === undefined ||
        path.relative(skippedDirectory, child) !== '') &&
      !addDirectoryTree(child, modifiedTimes, skippedDirectory)
    ) {
      return false;
    }
  }
  return true;
}

function isDirectory(fileName: string): boolean {
  try {
    return fs.statSync(fileName).isDirectory();
  } catch {
    return false;
  }
}

/** -1 for a directory that is gone. */
function getModifiedTime(directory: string): number {
  try {
    return fs.statSync(directory).mtimeMs;
  } catch {
    return -1;
  }
}

/**
 * The project's files as last classified; `undefined` before then. The
 * orphan program contains the whole primary project too.
 */
function getLastKnownProjectFiles(
  typeScriptInstance: TypeScriptInstance,
): ProjectFiles | undefined {
  return typeScriptInstance.projectFilesCache.get(
    typeScriptInstance.resolvedFilePathCache(
      typeScriptInstance.orphanProgram?.id ?? typeScriptInstance.configFilePath,
    ),
  );
}

/** Whether the file was in the project when its files were last listed. */
function isKnownProjectFile(
  typeScriptInstance: TypeScriptInstance,
  fileName: string,
): boolean {
  return (
    getLastKnownProjectFiles(typeScriptInstance)?.sourceFileNames.filePaths.has(
      typeScriptInstance.resolvedFilePathCache(fileName),
    ) ?? false
  );
}

/** `undefined` for an empty set, so the field is omitted from the request. */
function mapApiFacingFileNames(
  fileNames: ReadonlySet<string> | undefined,
  toApiFacingFileNames: (fileName: string) => string[],
): string[] | undefined {
  if (!fileNames || fileNames.size === 0) {
    return undefined;
  }
  return [...fileNames].flatMap(toApiFacingFileNames);
}

/**
 * For one of webpack's names, every name the API may know the file under:
 * its own, if it is of a kind TypeScript reads, and those of its layers - a
 * `.vue` file's blocks each have one (see getVueBlockName).
 *
 * A name ts-loader would make up for the file only counts while a layer has
 * it: a real file can have that name too (see avoidRealFileName), and would
 * be reported as changed or deleted in the other's place.
 */
function makeApiFacingFileNamesLookup(
  typeScriptInstance: TypeScriptInstance,
): (fileName: string) => string[] {
  const { resolvedFilePathCache } = typeScriptInstance;
  const layerFileNames = new Map<FilePath, string[]>();
  for (const {
    fileName,
    resourcePath,
  } of typeScriptInstance.layeredFiles.values()) {
    getOrCreate(
      layerFileNames,
      resolvedFilePathCache(resourcePath),
      () => [],
    ).push(fileName);
  }
  return fileName => [
    ...new Set(
      [
        ...(toApiFacingFileName(fileName) === fileName ? [fileName] : []),
        ...(layerFileNames.get(resolvedFilePathCache(fileName)) ?? []),
      ].map(apiFileName => path.resolve(apiFileName)),
    ),
  ];
}

function openPrimaryProject(
  typeScriptInstance: TypeScriptInstance,
  fileName: string,
  changes: SnapshotChanges,
  changedFileNames?: ReadonlySet<string>,
) {
  const snapshot = updateSnapshot(
    typeScriptInstance,
    fileName,
    typeScriptInstance.primaryProjectOpened
      ? changes
      : { ...changes, openProjects: [typeScriptInstance.configFilePath] },
    changedFileNames,
  );
  typeScriptInstance.primaryProjectOpened = true;

  return {
    snapshot,
    primaryProject: getPrimaryProject(typeScriptInstance, snapshot),
  };
}

type CompiledAs = Pick<
  FileLayer,
  'blockName' | 'displayFileName' | 'resource' | 'keepsStoredErrors'
>;

/**
 * Layers `contents` - what webpack handed the loader, which can differ from
 * disk (another loader ran first) or not exist there at all - over the
 * snapshot, so every later snapshot and program sees it.
 *
 * The primary project is refreshed only on the first call of a build (see
 * https://github.com/microsoft/TypeScript/issues/63875#issuecomment-5513828692),
 * in the request that carries the layer.
 *
 * A snapshot update costs time that grows with the project, so a file the
 * API has already read the same text of from disk isn't sent at once: its
 * layer waits for the next update anything else needs.
 */
function layerFileContents(
  typeScriptInstance: TypeScriptInstance,
  moduleFile: ModuleFile,
  contents: string,
): Snapshot {
  const { previousSnapshot, snapshotIsCurrent } = stageFileLayer(
    typeScriptInstance,
    moduleFile,
    contents,
  );
  if (previousSnapshot === undefined) {
    return openPrimaryProject(typeScriptInstance, moduleFile.apiFileName, {
      ensurePrograms: true,
    }).snapshot;
  }
  return snapshotIsCurrent
    ? previousSnapshot
    : replaceSnapshot(typeScriptInstance, { ensurePrograms: true });
}

interface StagedFileLayer {
  /** `undefined` if there is none, or webpack has reported changes since. */
  previousSnapshot: Snapshot | undefined;
  /** Whether `previousSnapshot` already has the file with this text. */
  snapshotIsCurrent: boolean;
}

/**
 * layerFileContents without the snapshot update: the layer goes with the
 * next one.
 */
function stageFileLayer(
  typeScriptInstance: TypeScriptInstance,
  { apiFileName: fileName, resourcePath, compiledAs }: ModuleFile,
  contents: string,
): StagedFileLayer {
  const {
    resolvedFilePathCache,
    layeredFiles,
    virtualResourcePaths,
    filesSeenOnDisk,
  } = typeScriptInstance;
  const layerKey = resolvedFilePathCache(fileName);
  const resourceKey = resolvedFilePathCache(resourcePath);
  refreshChangedFileLayers(typeScriptInstance);
  const previousLayer = layeredFiles.get(layerKey);
  // A rebuild compiles again every file that imports a changed one, each
  // with the text it had before. A file that was on disk when it was last
  // looked at, and that webpack's watcher hasn't reported since, isn't
  // looked at again: a read of each took 5% or more of such a rebuild on
  // macOS and Windows.
  const unchangedOnDisk =
    previousLayer !== undefined &&
    previousLayer.contents === contents &&
    filesSeenOnDisk.has(layerKey);
  // Only a file that was there can be seen to have gone.
  const wasFile =
    unchangedOnDisk ||
    typeScriptInstance.inputFiles.isFile(resourcePath) === true;
  const previousSnapshot = hasPendingChanges(typeScriptInstance)
    ? undefined
    : typeScriptInstance.snapshot;
  const snapshotIsCurrent =
    previousSnapshot !== undefined &&
    snapshotHasContents(
      typeScriptInstance,
      previousSnapshot,
      fileName,
      contents,
    );
  let differsFromDisk: boolean;
  if (unchangedOnDisk) {
    differsFromDisk = previousLayer.differsFromDisk;
  } else {
    // Text the API holds without ever having been given it, it read from
    // disk: reading every compiled file again here would only repeat that.
    // Not `layeredFiles`: the API keeps the layer of a file that is dropped
    // from there.
    const diskContents =
      snapshotIsCurrent && !typeScriptInstance.everLayeredFiles.has(layerKey)
        ? contents
        : readDiskFile(fileName);
    differsFromDisk = diskContents !== contents;
    if (diskContents === undefined && previousLayer === undefined) {
      typeScriptInstance.layerOnlyFileAdded = true;
    }
    if (diskContents === undefined && wasFile && !fs.existsSync(resourcePath)) {
      virtualResourcePaths.add(resourceKey);
    } else {
      virtualResourcePaths.delete(resourceKey);
    }
    // Only under the name webpack watches the file by: a change to a file
    // of a name ts-loader made up (an added suffix, a Vue block's) is never
    // reported.
    if (diskContents !== undefined && wasFile && layerKey === resourceKey) {
      filesSeenOnDisk.add(layerKey);
    } else {
      filesSeenOnDisk.delete(layerKey);
    }
  }
  typeScriptInstance.everLayeredFiles.add(layerKey);
  const fileLayer: FileLayer = {
    ...compiledAs,
    fileName,
    contents,
    resourcePath,
    wasFile,
    differsFromDisk,
  };
  typeScriptInstance.unsentFileLayers.set(layerKey, fileLayer);
  typeScriptInstance.unsentRemovedLayerPaths.delete(layerKey);
  typeScriptInstance.removedFileLayers.delete(layerKey);
  layeredFiles.set(layerKey, fileLayer);
  return { previousSnapshot, snapshotIsCurrent };
}

/**
 * As the TypeScript process would read it, which is from the disk whatever
 * webpack's input file system holds. `undefined` if it can't be read.
 */
function readDiskFile(fileName: string): string | undefined {
  try {
    // webpack strips a byte order mark before a loader sees the file.
    return fs.readFileSync(fileName, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return undefined;
  }
}

/**
 * A layer outlives its file, so a removed file's has to go before the next
 * update or restart hands it to the API. `removedFileNames` are webpack's
 * names, so they are matched with the name webpack compiled each layer
 * under: a layer's own may carry a suffix (see toApiFacingFileName), and
 * one file can have several layers (see getVueBlockName).
 */
function forgetRemovedFileLayers(
  typeScriptInstance: TypeScriptInstance,
  removedFileNames: ReadonlySet<string> | undefined,
  compilingFileName?: string,
) {
  if (removedFileNames === undefined || removedFileNames.size === 0) {
    return;
  }
  const { resolvedFilePathCache } = typeScriptInstance;
  const compilingKey =
    compilingFileName === undefined
      ? undefined
      : resolvedFilePathCache(compilingFileName);
  forgetMissingOrphanRoots(typeScriptInstance);
  const removedKeys = new Set(
    [...removedFileNames].map(fileName => resolvedFilePathCache(fileName)),
  );
  for (const [layerKey, layeredFile] of typeScriptInstance.layeredFiles) {
    const resourceKey = resolvedFilePathCache(layeredFile.resourcePath);
    if (layerKey === compilingKey || !removedKeys.has(resourceKey)) {
      continue;
    }
    const hasOwnName = layerKey === resourceKey;
    // Still there: put back since the watcher looked, or reported under
    // another casing of its name.
    if (hasOwnName && refreshFileLayer(typeScriptInstance, layerKey)) {
      continue;
    }
    // A name ts-loader made up only comes back by being compiled, which
    // layers it anew. A file's own name can come back without that, and is
    // kept for refreshChangedFileLayers. A made-up name that a real file has
    // too (see avoidRealFileName) can't be hidden, or the API would miss
    // that file.
    if (hasOwnName) {
      typeScriptInstance.removedFileLayers.set(layerKey, layeredFile);
    }
    if (hasOwnName || !fs.existsSync(layeredFile.fileName)) {
      hideFileLayer(typeScriptInstance, layerKey, layeredFile);
    } else {
      forgetFileLayer(typeScriptInstance, layerKey);
    }
    // Left over from a build whose recheck failed, it would be the file
    // the next recheck opens the project with.
    typeScriptInstance.changedFilesThisBuild.delete(layeredFile.fileName);
  }
}

/**
 * Once it has a layer for a file, the API reads no more of the file itself.
 * A change to one that webpack no longer compiles would never reach it, and
 * a removed one, whose layer is hidden, would stay hidden when put back. So
 * the layer of each file that webpack's watcher reports is brought into step
 * with the disk, to stand until the file is next compiled.
 */
function refreshChangedFileLayers(typeScriptInstance: TypeScriptInstance) {
  for (const changedFileName of typeScriptInstance.pendingChangedFiles ?? []) {
    refreshFileLayer(
      typeScriptInstance,
      typeScriptInstance.resolvedFilePathCache(changedFileName),
    );
  }
}

/**
 * Gives the layer the file's text as it is on disk. Returns false if there
 * is nothing to do it with: no layer, or no file to read.
 *
 * Only for a layer of the file's own name: what one of a name ts-loader made
 * up holds is in no file.
 */
function refreshFileLayer(
  typeScriptInstance: TypeScriptInstance,
  layerKey: FilePath,
): boolean {
  const { layeredFiles, removedFileLayers } = typeScriptInstance;
  const removedLayer = removedFileLayers.get(layerKey);
  const previousLayer = layeredFiles.get(layerKey) ?? removedLayer;
  if (
    previousLayer === undefined ||
    typeScriptInstance.resolvedFilePathCache(previousLayer.resourcePath) !==
      layerKey
  ) {
    return false;
  }
  const contents = readDiskFile(previousLayer.fileName);
  if (contents === undefined) {
    return false;
  }
  const fileLayer: FileLayer = {
    ...previousLayer,
    contents,
    wasFile: true,
    differsFromDisk: false,
  };
  layeredFiles.set(layerKey, fileLayer);
  if (removedLayer !== undefined || contents !== previousLayer.contents) {
    typeScriptInstance.unsentFileLayers.set(layerKey, fileLayer);
  }
  removedFileLayers.delete(layerKey);
  typeScriptInstance.unsentRemovedLayerPaths.delete(layerKey);
  typeScriptInstance.virtualResourcePaths.delete(layerKey);
  // Read since the watcher's report, so its compile needn't read it again.
  typeScriptInstance.filesSeenOnDisk.add(layerKey);
  return true;
}

function forgetFileLayer(
  typeScriptInstance: TypeScriptInstance,
  layerKey: FilePath,
) {
  typeScriptInstance.unsentFileLayers.delete(layerKey);
  typeScriptInstance.layeredFiles.delete(layerKey);
  typeScriptInstance.filesSeenOnDisk.delete(layerKey);
  // Or it stays a root of the synthetic program, which is then reconfigured
  // the next time a file is compiled in it.
  forgetOrphanRoot(typeScriptInstance, layerKey);
}

/**
 * Forgets the layer and hides its name from the API, which keeps a layer
 * whatever it is told of the file, and finds it again when it next lists the
 * directory.
 */
function hideFileLayer(
  typeScriptInstance: TypeScriptInstance,
  layerKey: FilePath,
  { fileName }: FileLayer,
) {
  forgetFileLayer(typeScriptInstance, layerKey);
  typeScriptInstance.unsentRemovedLayerPaths.set(
    layerKey,
    path.resolve(fileName),
  );
}

function forgetOrphanRoot(
  typeScriptInstance: TypeScriptInstance,
  rootKey: FilePath,
) {
  if (typeScriptInstance.orphanRootFileNames.delete(rootKey)) {
    typeScriptInstance.orphanProgramParams = undefined;
  }
}

/**
 * For a new process, when webpack hasn't said which files were removed:
 * drops the layers of files that have gone.
 */
function forgetMissingFileLayers(typeScriptInstance: TypeScriptInstance) {
  const { layeredFiles, inputFiles } = typeScriptInstance;
  for (const [layerKey, layeredFile] of layeredFiles) {
    if (isMissing(inputFiles, layeredFile)) {
      forgetFileLayer(typeScriptInstance, layerKey);
    }
  }
  forgetMissingOrphanRoots(typeScriptInstance);
}

/**
 * A root of the synthetic program that this process has no layer for (one
 * carried over from the process it replaced) is a file it reads from disk,
 * so the disk says whether it is still there.
 */
function forgetMissingOrphanRoots(typeScriptInstance: TypeScriptInstance) {
  const { orphanRootFileNames, layeredFiles } = typeScriptInstance;
  for (const [rootKey, fileName] of orphanRootFileNames) {
    if (!layeredFiles.has(rootKey) && !fs.existsSync(fileName)) {
      forgetOrphanRoot(typeScriptInstance, rootKey);
    }
  }
}

/**
 * Only what is known counts: a file webpack's file system never had as a
 * file (a virtual resource), or can't tell about now, is taken to be there.
 */
function isMissing({ isFileNow }: InputFiles, layeredFile: FileLayer) {
  return layeredFile.wasFile && isFileNow(layeredFile.resourcePath) === false;
}

/**
 * Every program that holds the file has to agree: the file is compiled in
 * one of them, and a program can lag behind the snapshot's files.
 */
function snapshotHasContents(
  typeScriptInstance: TypeScriptInstance,
  snapshot: Snapshot,
  fileName: string,
  contents: string,
): boolean {
  const primaryText = getPrimaryProgram(
    typeScriptInstance,
    snapshot,
  )?.getSourceFile(fileName)?.text;
  if (primaryText !== undefined && primaryText !== contents) {
    return false;
  }
  const orphanText = getOrphanProgram(
    typeScriptInstance,
    snapshot,
  )?.getSourceFile(fileName)?.text;
  return orphanText === undefined
    ? primaryText !== undefined
    : orphanText === contents;
}

function getPrimaryProject(
  { configFilePath }: TypeScriptInstance,
  snapshot: Snapshot,
): Project | undefined {
  return snapshot.getConfiguredProject(configFilePath);
}

function getPrimaryProgram(
  typeScriptInstance: TypeScriptInstance,
  snapshot: Snapshot,
): Program | undefined {
  return getPrimaryProject(typeScriptInstance, snapshot)?.program;
}

function getOrphanProgram(
  { orphanProgram }: TypeScriptInstance,
  snapshot: Snapshot,
): Program | undefined {
  return orphanProgram && snapshot.getProject(orphanProgram.id)?.program;
}

/**
 * What has been asked of a program, kept for as long as the program lasts:
 * each answer costs a round trip, and a snapshot's programs don't change
 * (a new snapshot has new `Program` objects). Asked for on every compiled
 * file, the file list was over half the time of a 4800-file build.
 */
interface ProgramInfo {
  sourceFileNames?: SourceFileNames;
  configFileParsingDiagnostics?: readonly Diagnostic[];
  configFileNames?: readonly string[];
}

const programInfos = new WeakMap<Program, ProgramInfo>();

function getProgramInfo(program: Program): ProgramInfo {
  return getOrCreate(programInfos, program, (): ProgramInfo => ({}));
}

function getSourceFileNames(
  typeScriptInstance: TypeScriptInstance,
  program: Program,
): SourceFileNames {
  const programInfo = getProgramInfo(program);
  if (programInfo.sourceFileNames === undefined) {
    const fileNames = program.getSourceFileNames();
    programInfo.sourceFileNames = {
      fileNames,
      filePaths: toFilePaths(typeScriptInstance, fileNames),
    };
  }
  return programInfo.sourceFileNames;
}

function getConfigFileParsingDiagnostics(
  program: Program,
): readonly Diagnostic[] {
  return (getProgramInfo(program).configFileParsingDiagnostics ??=
    program.getConfigFileParsingDiagnostics());
}

function getConfigFileNames(program: Program): readonly string[] {
  return (getProgramInfo(program).configFileNames ??=
    program.getConfigFileNames());
}

interface FileSnapshot {
  snapshot: Snapshot;
  /** Set if the file is compiled in the orphan program. */
  syntheticProgramId?: SyntheticProjectId;
}

function prepareSnapshotForFile(
  typeScriptInstance: TypeScriptInstance,
  moduleFile: ModuleFile,
  contents: string,
): FileSnapshot {
  const { apiFileName, forceSyntheticRoot } = moduleFile;
  // Layered first: a layered file appears in directory listings, so it can
  // change what the project's `include` globs match.
  const snapshot = layerFileContents(typeScriptInstance, moduleFile, contents);
  const primaryProject = getPrimaryProject(typeScriptInstance, snapshot);
  const primaryProgram = primaryProject?.program;
  if (
    isCompiledInPrimaryProgram(
      typeScriptInstance,
      primaryProgram,
      forceSyntheticRoot,
      program =>
        program.getSourceFile(apiFileName) !== undefined &&
        !isLinkedLibraryFile(
          typeScriptInstance,
          typeScriptInstance.configFilePath,
          program,
          apiFileName,
        ),
    )
  ) {
    return { snapshot };
  }

  return ensureOrphanProgram(
    typeScriptInstance,
    getPrimaryConfig(typeScriptInstance, primaryProject),
    apiFileName,
    forceSyntheticRoot,
  );
}

/**
 * Whether a file is compiled in the primary program, not the synthetic one.
 * `isPrimaryProgramFile` is only asked where the answer rests on it.
 */
function isCompiledInPrimaryProgram(
  typeScriptInstance: TypeScriptInstance,
  primaryProgram: Program | undefined,
  forceSyntheticRoot: boolean,
  isPrimaryProgramFile: (primaryProgram: Program) => boolean,
): boolean {
  // With config overrides every file is compiled in the synthetic program.
  if (
    primaryProgram === undefined ||
    getOverriddenConfig(typeScriptInstance) !== undefined
  ) {
    return false;
  }
  return (
    // A broken tsconfig must surface; a synthetic program would hide it.
    getConfigFileParsingDiagnostics(primaryProgram).length > 0 ||
    (!forceSyntheticRoot && isPrimaryProgramFile(primaryProgram))
  );
}

/**
 * The errors of a tsconfig.json that can't be used. None with config
 * overrides: files aren't compiled with the primary program's config then,
 * and the overridden config's own errors are looked at first (see
 * cannotBeUsed).
 */
function getPrimaryConfigErrors(
  typeScriptInstance: TypeScriptInstance,
  primaryProgram: Program | undefined,
): readonly Diagnostic[] {
  return primaryProgram === undefined ||
    getOverriddenConfig(typeScriptInstance) !== undefined
    ? []
    : getConfigFileParsingDiagnostics(primaryProgram);
}

/** Whether the overridden config can't be used: no file is compiled then. */
function cannotBeUsed(
  overriddenConfig: ParsedCommandLine | undefined,
): overriddenConfig is ParsedCommandLine {
  return overriddenConfig !== undefined && overriddenConfig.errors.length > 0;
}

/**
 * Whether the program has the file as an external library's though webpack
 * found it outside node_modules: a linked package's (`npm link`, a
 * workspace), which webpack names by its real path. The API skips emit for
 * an external library's file unless it is a root, and classic ts-loader
 * compiled these.
 */
function isLinkedLibraryFile(
  typeScriptInstance: TypeScriptInstance,
  projectKey: string,
  program: Program,
  fileName: string,
): boolean {
  return getProjectFiles(
    typeScriptInstance,
    projectKey,
    program,
  ).linkedLibraryFilePaths.has(
    typeScriptInstance.resolvedFilePathCache(fileName),
  );
}

/** The config the orphan program takes its roots and options from. */
function getPrimaryConfig(
  typeScriptInstance: TypeScriptInstance,
  primaryProject: Project | undefined,
): ParsedCommandLine {
  return (
    getOverriddenConfig(typeScriptInstance) ??
    primaryProject?.parsedCommandLine ??
    parseProjectConfig(typeScriptInstance)
  );
}

/**
 * The one synthetic program shared by every "orphan" file the primary
 * project doesn't include - like classic ts-loader's single program. Its
 * roots are the primary project's, plus each orphan the program doesn't
 * already contain via an import (or always, under `forceRoot` - see
 * needsSyntheticRoot). As a superset of the primary project it's also the
 * full import graph for recheckAllTransitiveDependants.
 */
function ensureOrphanProgram(
  typeScriptInstance: TypeScriptInstance,
  primaryConfig: ParsedCommandLine,
  fileName: string,
  forceRoot: boolean,
): Required<FileSnapshot> {
  const { orphanProgram, orphanRootFileNames } = typeScriptInstance;
  const canonicalFileName = typeScriptInstance.resolvedFilePathCache(fileName);
  if (orphanProgram) {
    const hasFile = (snapshot: Snapshot) =>
      getOrphanProgram(typeScriptInstance, snapshot)?.getSourceFile(
        fileName,
      ) !== undefined;
    const snapshot = typeScriptInstance.snapshot!;
    const orphanProgramId = orphanProgram.id;
    // Not as a file to emit, if it is a linked package's and no root yet.
    function hasFileToEmit() {
      const program = getOrphanProgram(typeScriptInstance, snapshot);
      return (
        program?.getSourceFile(fileName) !== undefined &&
        !isLinkedLibraryFile(
          typeScriptInstance,
          orphanProgramId,
          program,
          fileName,
        )
      );
    }
    if (
      forceRoot ? orphanRootFileNames.has(canonicalFileName) : hasFileToEmit()
    ) {
      const reconfigured = reconfigureOrphanProgram(
        typeScriptInstance,
        primaryConfig,
        fileName,
        orphanProgram,
      );
      // The program may only have had the file as a root that has since been
      // dropped (the file was deleted, and is back): it is added again below.
      if (
        forceRoot ||
        reconfigured.snapshot === snapshot ||
        hasFile(reconfigured.snapshot)
      ) {
        return reconfigured;
      }
    }
  }

  addOrphanRoot(typeScriptInstance, primaryConfig, fileName, forceRoot);
  if (!orphanProgram) {
    return createOrphanProgram(typeScriptInstance, primaryConfig, fileName);
  }
  const reconfigured = reconfigureOrphanProgram(
    typeScriptInstance,
    primaryConfig,
    fileName,
    orphanProgram,
    true,
  );
  reclassifyLinkedLibraryFiles(
    typeScriptInstance,
    orphanProgram.id,
    getOrphanProgram(typeScriptInstance, reconfigured.snapshot)!,
    fileName,
  );
  return reconfigured;
}

/**
 * For a linked package's file that has become a root (see
 * isLinkedLibraryFile). It is no external library's file any more, nor are
 * the files it imports by relative path, and getProjectFiles can't tell: the
 * program's file names, which it goes by, are the same.
 */
function reclassifyLinkedLibraryFiles(
  typeScriptInstance: TypeScriptInstance,
  projectKey: string,
  program: Program,
  rootFileName: string,
) {
  const projectFiles = getProjectFiles(typeScriptInstance, projectKey, program);
  const { linkedLibraryFilePaths } = projectFiles;
  if (
    !linkedLibraryFilePaths.has(
      typeScriptInstance.resolvedFilePathCache(rootFileName),
    )
  ) {
    return;
  }
  const linkedFileNames = projectFiles.sourceFileNames.fileNames.filter(
    fileName =>
      linkedLibraryFilePaths.has(
        typeScriptInstance.resolvedFilePathCache(fileName),
      ),
  );
  const metadata = batchInChunks(
    typeScriptInstance.api,
    linkedFileNames.map(fileName =>
      program.getSourceFileMetadata.gen(fileName),
    ),
  );
  const fileNames = linkedFileNames.filter(
    (_fileName, index) => metadata[index]?.isFromExternalLibrary === false,
  );
  const filePaths = toFilePaths(typeScriptInstance, fileNames);
  projectFiles.fileNames = [...projectFiles.fileNames, ...fileNames];
  projectFiles.dtsFileNames = [
    ...projectFiles.dtsFileNames,
    ...fileNames.filter(fileName =>
      constants.dtsDtsxOrDtsDtsxMapRegex.test(fileName),
    ),
  ];
  projectFiles.linkedLibraryFilePaths = new Set(
    [...linkedLibraryFilePaths].filter(filePath => !filePaths.has(filePath)),
  );
}

/**
 * With config overrides the orphan program holds every file, so the config's
 * own roots arrive here too; they're roots already.
 */
function addOrphanRoot(
  typeScriptInstance: TypeScriptInstance,
  primaryConfig: ParsedCommandLine,
  fileName: string,
  forceRoot: boolean,
) {
  const filePath = typeScriptInstance.resolvedFilePathCache(fileName);
  if (
    forceRoot ||
    !primaryConfig.fileNames.some(
      rootFileName =>
        typeScriptInstance.resolvedFilePathCache(rootFileName) === filePath,
    )
  ) {
    typeScriptInstance.orphanRootFileNames.set(filePath, fileName);
    typeScriptInstance.orphanProgramParams = undefined;
  }
}

function createOrphanProgram(
  typeScriptInstance: TypeScriptInstance,
  primaryConfig: ParsedCommandLine,
  fileName: string,
): Required<FileSnapshot> {
  const { params, configuration } = getOrphanProgramParams(
    typeScriptInstance,
    primaryConfig,
  );
  const snapshot = updateSnapshot(typeScriptInstance, fileName, {
    createPrograms: [params],
  });
  const syntheticProgramId = snapshot.operation.createdPrograms![0].id;
  typeScriptInstance.orphanProgram = { id: syntheticProgramId, configuration };
  return { snapshot, syntheticProgramId };
}

/**
 * Keeps the orphan program's options and the primary project's share of its
 * roots in step with the primary project's own (e.g. after a full rescan).
 * Unless `always`, only if they have changed.
 */
function reconfigureOrphanProgram(
  typeScriptInstance: TypeScriptInstance,
  primaryConfig: ParsedCommandLine,
  fileName: string,
  orphanProgram: SyntheticProgram,
  always = false,
): Required<FileSnapshot> {
  const { params, configuration } = getOrphanProgramParams(
    typeScriptInstance,
    primaryConfig,
  );
  if (always || orphanProgram.configuration !== configuration) {
    orphanProgram.configuration = configuration;
    updateSnapshot(typeScriptInstance, fileName, {
      reconfigurePrograms: [{ id: orphanProgram.id, ...params }],
    });
  }
  return {
    snapshot: typeScriptInstance.snapshot!,
    syntheticProgramId: orphanProgram.id,
  };
}

/**
 * Sorting and serializing every root for each file compiled in the program
 * grows with the square of the project, so the result is kept for as long
 * as the config object and the extra roots are the same.
 */
function getOrphanProgramParams(
  typeScriptInstance: TypeScriptInstance,
  primaryConfig: ParsedCommandLine,
): NonNullable<TypeScriptInstance['orphanProgramParams']> {
  let cached = typeScriptInstance.orphanProgramParams;
  if (cached?.primaryConfig !== primaryConfig) {
    const params = {
      rootFiles: [
        ...new Set([
          ...primaryConfig.fileNames,
          ...typeScriptInstance.orphanRootFileNames.values(),
        ]),
      ].sort(),
      compilerOptions: primaryConfig.options,
      options: { projectReferences: primaryConfig.projectReferences },
    };
    cached = { primaryConfig, params, configuration: JSON.stringify(params) };
    typeScriptInstance.orphanProgramParams = cached;
  }
  return cached;
}

/** A module's file as the API is given it - see getModuleFile. */
interface ModuleFile {
  /** The name used for API calls - see toApiFacingFileName. */
  apiFileName: string;
  filePath: FilePath;
  /** OS-native. */
  resourcePath: string;
  compiledAs: CompiledAs;
  /** See needsSyntheticRoot. */
  forceSyntheticRoot: boolean;
}

/**
 * The same for a file that is compiled and for one restored from webpack's
 * cache, so that a restored file is the one its compile made.
 */
function getModuleFile(
  instance: TSInstance,
  fileName: string,
  resourcePath: string,
  blockName: string | undefined,
  resource: string,
): ModuleFile {
  const apiFileName = avoidRealFileName(
    instance.typeScriptApiInstance,
    toApiFacingFileName(fileName, blockName),
    resourcePath,
  );
  return {
    apiFileName,
    filePath: instance.resolvedFilePathCache(apiFileName),
    resourcePath: path.normalize(resourcePath),
    compiledAs: { blockName, displayFileName: fileName, resource },
    forceSyntheticRoot: needsSyntheticRoot(instance.loaderOptions, fileName),
  };
}

/**
 * The API skips emit for a node_modules file unless it's an explicit root
 * (matching classic ts-loader's default refusal to compile .ts there);
 * `allowTsInNodeModules` opts in via the synthetic program, which does list
 * it as a root.
 */
function needsSyntheticRoot(
  loaderOptions: LoaderOptions,
  fileName: string,
): boolean {
  return loaderOptions.allowTsInNodeModules && isInNodeModules(fileName);
}

/**
 * The name used for API calls. The API rejects a file whose extension it
 * doesn't know (e.g. a Vue SFC's `<script>` block) and offers no way to set
 * its ScriptKind, so such a file is layered under its name with `.ts`
 * appended - appended, so relative imports still resolve from its directory.
 */
function toApiFacingFileName(fileName: string, blockName?: string) {
  if (blockName !== undefined) {
    const extension = /\.tsx?$/.exec(fileName)?.[0] ?? '';
    return `${fileName.slice(0, fileName.length - extension.length)}.${blockName}${extension || '.ts'}`;
  }
  return constants.tsTsxJsJsxRegex.test(fileName) ||
    constants.jsonRegex.test(fileName)
    ? fileName
    : `${fileName}.ts`;
}

/**
 * Whether TypeScript has a file that no file on disk has the name of, and so
 * has it from ts-loader alone: one under a name ts-loader made up (a file of
 * an extension TypeScript doesn't read, a Vue block, one that
 * `appendTsSuffixTo` names - see toApiFacingFileName), or a virtual module.
 */
function hasFileNotOnDisk({
  layeredFiles,
  resolvedFilePathCache,
  virtualResourcePaths,
}: TypeScriptInstance) {
  for (const [layerKey, { resourcePath }] of layeredFiles) {
    const resourceKey = resolvedFilePathCache(resourcePath);
    if (resourceKey !== layerKey || virtualResourcePaths.has(resourceKey)) {
      return true;
    }
  }
  return false;
}

/**
 * A name ts-loader makes up can be one that a real file has
 * (`schema.graphql.ts` beside `schema.graphql`). To TypeScript the two would
 * be one file, and what ts-loader layers under the name would be all it sees
 * of the real one. So the compiled file then gets another name.
 *
 * Only looked for when the file is first layered, and kept from then on: a
 * real file that takes the name later is not noticed.
 */
function avoidRealFileName(
  { layeredFiles, resolvedFilePathCache }: TypeScriptInstance,
  apiFileName: string,
  resourcePath: string,
): string {
  const resourceKey = resolvedFilePathCache(resourcePath);
  if (resolvedFilePathCache(apiFileName) === resourceKey) {
    return apiFileName;
  }
  const alternativeFileName = apiFileName.replace(/(\.tsx?)$/, '.ts-loader$1');
  for (const layerFileName of [alternativeFileName, apiFileName]) {
    const layeredFile = layeredFiles.get(resolvedFilePathCache(layerFileName));
    if (
      layeredFile !== undefined &&
      resolvedFilePathCache(layeredFile.resourcePath) === resourceKey
    ) {
      return layerFileName;
    }
  }
  return fs.existsSync(apiFileName) ? alternativeFileName : apiFileName;
}

/**
 * vue-loader sends each block of a `.vue` file through the loaders as a
 * request for that same file (`App.vue?vue&type=template&ts=true`). Under
 * one name, whichever block is compiled last would be what an import of the
 * file resolves to, and a template has no default export. So the script
 * keeps the file's name and any other block gets a name of its own.
 */
function getVueBlockName(resourceQuery: string): string | undefined {
  if (!/[?&]vue(&|=|$)/.test(resourceQuery)) {
    return undefined;
  }
  const query = new URLSearchParams(resourceQuery.slice(1));
  const type = query.get('type');
  if (type === null || type === 'script') {
    return undefined;
  }
  const index = query.get('index');
  return [type, ...(index === null ? [] : [index])]
    .join('.')
    .replace(/[^\w.-]/g, '_');
}

function getOutputAndSourceMapFromTypeScriptEmit(emitResult: EmitOutput) {
  let outputText: string | undefined;
  let sourceMapText: string | undefined;

  for (const [fileName, outputFile] of emitResult.outputFiles) {
    if (constants.jsJsxMap.test(fileName)) {
      sourceMapText = outputFile.text;
    } else if (constants.jsJsx.test(fileName)) {
      outputText = outputFile.text;
    }
  }

  return { outputText, sourceMapText };
}

function registerTypeScriptDependencies(
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  program: Program,
  apiFileName: string,
  resolvedModules: readonly (ResolvedModule | undefined)[],
  projectKey: string,
  configFileNames: readonly string[],
  instance: TSInstance,
) {
  const typeScriptInstance = instance.typeScriptApiInstance;
  // Added to what the module already depends on: a loader that ran before
  // this one may have read other files to make the text it handed over.
  //
  // Not `fileName`: with a suffix appended it names no file, and the module
  // would no longer be rebuilt when its own file changes.
  loaderContext.addDependency(path.normalize(loaderContext.resourcePath));

  // Their versions go into buildMeta below.
  const dependencyVersionTags: string[] = [];
  const addDependency = (dependencyFileName: string) => {
    const watchableFileName = toWatchableFileName(
      typeScriptInstance,
      dependencyFileName,
    );
    if (watchableFileName === undefined) {
      return;
    }
    loaderContext.addDependency(watchableFileName);
    dependencyVersionTags.push(
      getDependencyVersionTag(
        instance,
        program,
        dependencyFileName,
        watchableFileName,
        loaderContext.rootContext,
      ),
    );
  };

  // Every .d.ts can affect type-checking without being in webpack's module
  // graph. Source files are limited to this file's own imports, or every
  // file would depend on every other.
  for (const dtsFileName of getProjectFiles(
    typeScriptInstance,
    projectKey,
    program,
  ).dtsFileNames) {
    if (dtsFileName !== apiFileName) {
      // API names are forward-slashed; webpack's addDependency rejects
      // non-native absolute paths on Windows.
      addDependency(path.normalize(dtsFileName));
    }
  }

  registerResolvedImportDependencies(
    typeScriptInstance,
    apiFileName,
    resolvedModules,
    getSourceFileNames(typeScriptInstance, program).filePaths,
    addDependency,
  );

  for (const configFileName of configFileNames) {
    // Made native, for the same reason as above.
    addConfigDependency(loaderContext, path.normalize(configFileName));
  }

  // A dependency can change this file's diagnostics without changing its
  // JS; without this, webpack could reuse a cached result with stale
  // diagnostics. Same buildMeta key as classic ts-loader.
  if (loaderContext._module?.buildMeta !== undefined) {
    loaderContext._module.buildMeta.tsLoaderDefinitionFileVersions =
      dependencyVersionTags;
  }
}

/**
 * A project's source files, without default-lib and external-library files.
 * Kept per project for as long as the program's file list has the same names
 * in it: content-only edits leave it unchanged, adding or removing a file
 * doesn't.
 */
function getProjectFiles(
  typeScriptInstance: TypeScriptInstance,
  projectKey: string,
  program: Program,
): ProjectFiles {
  const cacheKey = typeScriptInstance.resolvedFilePathCache(projectKey);
  const sourceFileNames = getSourceFileNames(typeScriptInstance, program);
  const cached = typeScriptInstance.projectFilesCache.get(cacheKey);
  if (
    cached &&
    sameFileNames(cached.sourceFileNames.fileNames, sourceFileNames.fileNames)
  ) {
    // So that the next comparison is of an array with itself.
    cached.sourceFileNames = sourceFileNames;
    return cached;
  }

  // From the files' metadata, not `getSourceFile`: that sends each file's
  // syntax tree, which nothing needs of a default-lib or node_modules file.
  const metadata = batchInChunks(
    typeScriptInstance.api,
    sourceFileNames.fileNames.map(fileName =>
      program.getSourceFileMetadata.gen(fileName),
    ),
  );
  const fileNames = sourceFileNames.fileNames.filter((_fileName, index) => {
    const fileMetadata = metadata[index];
    return (
      fileMetadata !== undefined &&
      !fileMetadata.isDefaultLibrary &&
      !fileMetadata.isFromExternalLibrary
    );
  });
  const projectFiles: ProjectFiles = {
    sourceFileNames,
    fileNames,
    dtsFileNames: fileNames.filter(fileName =>
      constants.dtsDtsxOrDtsDtsxMapRegex.test(fileName),
    ),
    linkedLibraryFilePaths: toFilePaths(
      typeScriptInstance,
      sourceFileNames.fileNames.filter(
        (fileName, index) =>
          metadata[index]?.isFromExternalLibrary && !isInNodeModules(fileName),
      ),
    ),
  };
  typeScriptInstance.projectFilesCache.set(cacheKey, projectFiles);
  return projectFiles;
}

/** Order-insensitive. */
function sameFileNames(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  const bSet = new Set(b);
  return a.every(name => bSet.has(name));
}

/**
 * Content hashes by source file: the API hands back the same object for as
 * long as a file's text is unchanged.
 */
const contentVersionTags = new WeakMap<object, string>();

/**
 * `"<file>@<hash of its text>"`. webpack hashes these into the names it
 * gives the output files, so the same sources have to give the same tags:
 * in any folder (the file is named relative to `context`, webpack's own),
 * and whichever of the files this process has compiled so far (the text is
 * the one on disk, of the file webpack watches for the dependency).
 */
function getDependencyVersionTag(
  instance: TSInstance,
  program: Program,
  dependencyFileName: string,
  watchableFileName: string,
  context: string,
): string {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const { dependencyVersionTags } = typeScriptInstance;
  const watchedFilePath = instance.resolvedFilePathCache(watchableFileName);
  let versionTag = dependencyVersionTags.get(watchedFilePath);
  if (versionTag === undefined) {
    const diskContents = getDiskContents(
      typeScriptInstance,
      program,
      dependencyFileName,
      watchableFileName,
    );
    if (diskContents === undefined) {
      // Only webpack's input file system holds it (a virtual module).
      versionTag = getVirtualFileVersionTag(
        instance,
        program,
        dependencyFileName,
      );
    } else {
      versionTag = toContentVersionTag(diskContents);
      dependencyVersionTags.set(watchedFilePath, versionTag);
    }
  }
  return `${toForwardSlashPath(
    path.relative(context, dependencyFileName),
  )}@${versionTag}`;
}

/**
 * The text of a dependency on disk, read only if nothing has it: a read of
 * every file of the project shows in a cold build on macOS.
 */
function getDiskContents(
  typeScriptInstance: TypeScriptInstance,
  program: Program,
  dependencyFileName: string,
  watchableFileName: string,
): string | undefined {
  const { everLayeredFiles, filesSeenOnDisk, layeredFiles } =
    typeScriptInstance;
  const filePath = typeScriptInstance.resolvedFilePathCache(watchableFileName);
  // A compiled file that had its text on disk when it was last looked at
  // (see stageFileLayer).
  const fileLayer = layeredFiles.get(filePath);
  if (
    fileLayer !== undefined &&
    !fileLayer.differsFromDisk &&
    filesSeenOnDisk.has(filePath)
  ) {
    return fileLayer.contents;
  }
  // A file TypeScript was never given the text of, it read from disk.
  if (
    !everLayeredFiles.has(filePath) &&
    typeScriptInstance.resolvedFilePathCache(dependencyFileName) === filePath
  ) {
    const text = program.getSourceFile(dependencyFileName)?.text;
    if (text !== undefined) {
      return text;
    }
  }
  return readDiskFile(watchableFileName);
}

/** From the text TypeScript was given for a file that isn't on disk. */
function getVirtualFileVersionTag(
  instance: TSInstance,
  program: Program,
  fileName: string,
): string {
  const compiledText = instance.typeScriptApiInstance.layeredFiles.get(
    instance.resolvedFilePathCache(fileName),
  )?.contents;
  if (compiledText !== undefined) {
    return toContentVersionTag(compiledText);
  }
  const sourceFile = program.getSourceFile(fileName);
  let versionTag = sourceFile && contentVersionTags.get(sourceFile);
  if (versionTag === undefined) {
    const text = sourceFile?.text;
    versionTag = text === undefined ? '?' : toContentVersionTag(text);
    if (sourceFile) {
      contentVersionTags.set(sourceFile, versionTag);
    }
  }
  return versionTag;
}

/**
 * Makes `fileName` depend on the project files it imports. A type-only
 * import is erased before webpack sees it, so this is the only thing that
 * rebuilds `fileName` when such a file changes.
 *
 * `resolvedModules` come with the file's compile, since `fileName` may have
 * just been edited.
 */
function registerResolvedImportDependencies(
  typeScriptInstance: TypeScriptInstance,
  fileName: string,
  resolvedModules: readonly (ResolvedModule | undefined)[],
  sourceFilePaths: ReadonlySet<FilePath>,
  addDependency: (dependencyFileName: string) => void,
) {
  const resolvedImports = toProjectImports(
    typeScriptInstance,
    fileName,
    resolvedModules,
    sourceFilePaths,
  );
  typeScriptInstance.directImportsCache.set(
    typeScriptInstance.resolvedFilePathCache(fileName),
    resolvedImports,
  );

  for (const dependencyFileName of resolvedImports) {
    addDependency(dependencyFileName);
  }
}

/**
 * `getDirectResolvedImports` through `directImportsCache`. Its keys go
 * through `resolvedFilePathCache`: a compile writes an entry under
 * webpack's spelling of the name and this reads it under the API's, which
 * differ on Windows.
 */
function getCachedDirectResolvedImports(
  typeScriptInstance: TypeScriptInstance,
  program: Program,
  fileNames: readonly string[],
  sourceFilePaths: ReadonlySet<FilePath>,
): (readonly string[])[] {
  const { directImportsCache } = typeScriptInstance;
  const uncachedFileNames = fileNames.filter(
    fileName =>
      !directImportsCache.has(
        typeScriptInstance.resolvedFilePathCache(fileName),
      ),
  );
  if (uncachedFileNames.length > 0) {
    const resolvedImports = getDirectResolvedImports(
      typeScriptInstance,
      program,
      uncachedFileNames,
      sourceFilePaths,
    );
    uncachedFileNames.forEach((fileName, index) =>
      directImportsCache.set(
        typeScriptInstance.resolvedFilePathCache(fileName),
        resolvedImports[index],
      ),
    );
  }
  return fileNames.map(fileName =>
    directImportsCache.get(typeScriptInstance.resolvedFilePathCache(fileName))!,
  );
}

/**
 * The other project files each of `fileNames` imports - see toProjectImports.
 */
function getDirectResolvedImports(
  typeScriptInstance: TypeScriptInstance,
  program: Program,
  fileNames: readonly string[],
  sourceFilePaths: ReadonlySet<FilePath>,
): string[][] {
  const { api } = typeScriptInstance;
  const sourceFiles = batchInChunks(
    api,
    fileNames.map(fileName => program.getSourceFile.gen(fileName)),
  );
  // Resolved as one flat list, not file by file, so that a batch holds a
  // bounded number of imports however many each file has.
  const requestsByFile = sourceFiles.map((sourceFile, index) =>
    getImportResolutionRequests(program, fileNames[index], sourceFile),
  );
  const resolvedModules = batchInChunks(api, requestsByFile.flat());

  let start = 0;
  return fileNames.map((fileName, index) => {
    const end = start + requestsByFile[index].length;
    const projectImports = toProjectImports(
      typeScriptInstance,
      fileName,
      resolvedModules.slice(start, end),
      sourceFilePaths,
    );
    start = end;
    return projectImports;
  });
}

/**
 * What each import of `fileName` resolves to, as one request to go beside
 * the file's other requests in `api.batch`: there it costs no round trip of
 * its own, once the API has sent the file's syntax tree. For one file only -
 * `all` takes the imports as arguments, so there can't be more of them than
 * Node.js can pass (see batchInChunks), which no one file has.
 */
function* resolveImports(
  { all }: TypeScriptInstance,
  program: Program,
  fileName: string,
): APIRequestGenerator<(ResolvedModule | undefined)[]> {
  const sourceFile = yield* program.getSourceFile.gen(fileName);
  return yield* all(
    ...getImportResolutionRequests(program, fileName, sourceFile),
  );
}

/**
 * A request for each import of `fileName`, to be resolved as the program
 * resolves it - so `paths`, `baseUrl`, package `exports` etc. count.
 */
function getImportResolutionRequests(
  program: Program,
  fileName: string,
  sourceFile: ReturnType<Program['getSourceFile']>,
) {
  return (sourceFile?.imports ?? []).map(specifierNode =>
    program.getResolvedModuleFromModuleSpecifier.gen(
      specifierNode as StringLiteralLikeNode,
      fileName,
    ),
  );
}

/**
 * The other project files among what `fileName`'s imports resolve to
 * (OS-native names). Unresolved imports and ones outside the project (e.g.
 * node_modules) are left out (see the aliasResolution test).
 */
function toProjectImports(
  typeScriptInstance: TypeScriptInstance,
  fileName: string,
  resolvedModules: readonly (ResolvedModule | undefined)[],
  sourceFilePaths: ReadonlySet<FilePath>,
): string[] {
  const filePath = typeScriptInstance.resolvedFilePathCache(fileName);
  const projectImports: string[] = [];
  for (const resolvedModule of resolvedModules) {
    if (
      !resolvedModule ||
      // A linked package's file counts - see isLinkedLibraryFile.
      (resolvedModule.isExternalLibraryImport &&
        isInNodeModules(resolvedModule.resolvedFileName))
    ) {
      continue;
    }
    const resolvedFilePath = typeScriptInstance.resolvedFilePathCache(
      resolvedModule.resolvedFileName,
    );
    if (
      sourceFilePaths.has(resolvedFilePath) &&
      resolvedFilePath !== filePath
    ) {
      projectImports.push(path.normalize(resolvedModule.resolvedFileName));
    }
  }
  return projectImports;
}

/**
 * The end-of-build type-check pass, matching classic ts-loader's afterCompile
 * re-check. Stores fresh diagnostics for:
 *
 * - every project file that directly or transitively imports a file changed
 *   in this build. webpack only rebuilds a module whose own dependencies
 *   changed, and a file doesn't register what its imports import.
 * - every project file webpack doesn't bundle (one the tsconfig includes, or
 *   only reached via a type-only import): all of them when webpack can't say
 *   what changed, otherwise just the changed ones.
 *
 * Once per build, not per compiled file: each call scans the project, and
 * per file it was over 80% of a 300-file rebuild with a wide fan-out. Twice
 * in a build that restores files - see restoreCachedFileLayers.
 */
export function recheckAllTransitiveDependants(
  instance: TSInstance,
  compilation: webpack.Compilation,
  getModulesByFile: () => ModulesByFile,
) {
  if (instance.loaderOptions.transpileOnly) {
    return;
  }
  const changedFileNames = recheckChangedFiles(
    instance,
    compilation,
    getModulesByFile,
  );
  if (changedFileNames === undefined) {
    return;
  }
  // In two steps - see restoreCachedFileLayers.
  for (const madeUpNames of [false, true]) {
    const restoredLayers = restoreCachedFileLayers(
      instance,
      compilation,
      madeUpNames,
    );
    const restoredRoots =
      !madeUpNames && restoreOrphanRoots(instance, compilation);
    if (restoredLayers || restoredRoots) {
      // For the restored files (see there for which), and the files whose
      // imports they satisfy; for the roots, the files of the synthetic
      // program that they make.
      recheckChangedFiles(
        instance,
        compilation,
        getModulesByFile,
        changedFileNames,
      );
    }
  }
}

/**
 * Returns the files that had changed, or `undefined` if there was nothing
 * to check, or no way to.
 *
 * `changedBeforeRestore` is what the build's first recheck returned, when
 * files were restored since - see restoreCachedFileLayers.
 */
function recheckChangedFiles(
  instance: TSInstance,
  compilation: webpack.Compilation,
  getModulesByFile: () => ModulesByFile,
  changedBeforeRestore?: readonly string[],
): readonly string[] | undefined {
  // For a build in which no file was compiled, and so nothing has looked.
  restartTypeScriptApiIfLayeredFileIsGone(instance);
  const typeScriptInstance = instance.typeScriptApiInstance;
  // Nothing else has webpack report a removed file that is put back, when
  // no module imports it.
  for (const removedLayer of typeScriptInstance.removedFileLayers.values()) {
    compilation.missingDependencies.add(removedLayer.resourcePath);
  }
  for (const removedFileName of typeScriptInstance.removedWatchedFiles) {
    compilation.missingDependencies.add(removedFileName);
  }
  const changedFileNames = typeScriptInstance.changedFilesThisBuild;
  const watcherChangedFiles = typeScriptInstance.watcherChangedFiles;
  const hadSnapshot = typeScriptInstance.snapshot !== undefined;
  if (
    (!hadSnapshot && !typeScriptInstance.recheckWithoutSnapshot) ||
    (changedFileNames.size === 0 && watcherChangedFiles?.size === 0)
  ) {
    return undefined;
  }
  const anchorFileName = findRecheckAnchor(
    typeScriptInstance,
    changedFileNames,
    hadSnapshot,
  );
  if (anchorFileName === undefined) {
    // What changed stays owed to a build that has a file to check.
    return undefined;
  }
  // Consumed up front so a later throw here can't replay the same recheck
  // (with a now-stale program) on the next build.
  typeScriptInstance.changedFilesThisBuild = new Set();
  typeScriptInstance.watcherChangedFiles = new Set();
  const { recheckEverything } = typeScriptInstance;
  typeScriptInstance.recheckEverything = false;

  const programs = refreshRecheckPrograms(
    typeScriptInstance,
    anchorFileName,
    changedFileNames,
  );
  if (programs === undefined) {
    return undefined;
  }
  const modulesByFile = getModulesByFile();
  const { filesToCheck, changed } = collectFilesToRecheck(
    instance,
    compilation,
    modulesByFile,
    programs,
    {
      changedFileNames,
      watcherChangedFiles,
      recheckEverything,
      changedBeforeRestore,
    },
  );
  if (
    getPrimaryConfigErrors(typeScriptInstance, programs.primaryProgram).length >
    0
  ) {
    // Each file compiled fails on a config that can't be used (see
    // failWithConfigErrors), and errors stored for a file here would take
    // the config's off its module. The files are found all the same, to be
    // watched, and checked once the config can be used.
    typeScriptInstance.recheckEverything = true;
    forgetStoredFileErrors(instance);
  } else {
    recordRecheckDiagnostics(
      instance,
      // No per-file loaderContext here; given to the error formatter.
      compilation.compiler.context,
      modulesByFile,
      programs,
      filesToCheck,
    );
    recordStaleDeclarationFiles(
      instance,
      compilation.compiler.context,
      modulesByFile,
      programs,
      changedFileNames,
      filesToCheck,
    );
  }
  forgetGoneFiles(
    instance,
    compilation,
    modulesByFile,
    programs.sourceFilePaths,
  );
  return changed;
}

/**
 * For a config that can't be used. No file is checked until it can be, so the
 * errors stored for files would be reported as they are, the ones fixed since
 * among them. A build that starts with such a config reports none of them.
 */
function forgetStoredFileErrors(instance: TSInstance) {
  const { layeredFiles } = instance.typeScriptApiInstance;
  for (const [filePath, pending] of instance.pendingDiagnostics) {
    // A `keepsStoredErrors` file's are all there is to go by.
    if (
      pending.errors.length > 0 &&
      !layeredFiles.get(filePath)?.keepsStoredErrors
    ) {
      // Not deleted: its module may hold the errors (see
      // reportPendingTypeScriptDiagnostics).
      instance.pendingDiagnostics.set(filePath, { ...pending, errors: [] });
    }
  }
  for (const [filePath, pending] of instance.pendingDeclarationFiles) {
    if (pending.errors.length > 0) {
      instance.pendingDeclarationFiles.set(filePath, {
        ...pending,
        errors: [],
      });
    }
  }
}

/**
 * The file the recheck updates the snapshot for (see updateSnapshot). Any
 * real project file will do. A build that compiled nothing through ts-loader
 * (e.g. only an unbundled file changed) falls back to one still on disk. So
 * does a new process: a file compiled before it was started may belong to
 * the synthetic program, which it doesn't have yet.
 */
function findRecheckAnchor(
  typeScriptInstance: TypeScriptInstance,
  changedFileNames: ReadonlySet<string>,
  hadSnapshot: boolean,
): string | undefined {
  const { orphanRootFileNames, layeredFiles, resolvedFilePathCache } =
    typeScriptInstance;
  return (
    (hadSnapshot
      ? [...changedFileNames].find(fileName => {
          const filePath = resolvedFilePathCache(fileName);
          return (
            (typeScriptInstance.orphanProgram !== undefined ||
              !orphanRootFileNames.has(filePath)) &&
            // One left over from a build whose recheck failed may have been
            // removed since.
            (layeredFiles.has(filePath) || fs.existsSync(fileName))
          );
        })
      : undefined) ??
    findExistingProjectFile(typeScriptInstance) ??
    // The config may list no file at all.
    [...orphanRootFileNames.values()].find(fileName => fs.existsSync(fileName))
  );
}

interface RecheckPrograms {
  primaryProgram: Program;
  /**
   * The orphan program if there is one, else the primary: the complete
   * import graph - see ensureOrphanProgram.
   */
  graphProgram: Program;
  /** `primaryProgram`'s files. None with config overrides. */
  primaryFilePaths: ReadonlySet<FilePath>;
  /**
   * Those of them that are compiled in the synthetic program all the same -
   * see isLinkedLibraryFile.
   */
  primaryLinkedLibraryFilePaths: ReadonlySet<FilePath>;
  /** `graphProgram`'s - see getProjectFiles. */
  projectFileNames: readonly string[];
  sourceFilePaths: ReadonlySet<FilePath>;
}

/**
 * Brings the snapshot and its programs up to date with the build.
 * `undefined` if there is no project to check, or its config has errors.
 */
function refreshRecheckPrograms(
  typeScriptInstance: TypeScriptInstance,
  anchorFileName: string,
  changedFileNames: ReadonlySet<string>,
): RecheckPrograms | undefined {
  const { configFilePath, orphanRootFileNames } = typeScriptInstance;
  refreshChangedFileLayers(typeScriptInstance);
  // Re-read every file compiled this build: if fileA imports fileB and both
  // changed, fileA's compile may have seen fileB's old content. A targeted
  // list rather than a full rescan, so directImportsCache survives.
  let { primaryProject } = openPrimaryProject(
    typeScriptInstance,
    anchorFileName,
    // The orphan program would otherwise keep serving its pre-notification
    // content.
    { ensurePrograms: true },
    changedFileNames,
  );
  if (primaryProject && typeScriptInstance.unsentRemovedLayerPaths.size > 0) {
    // The update above told the API of the removals, so it didn't hide their
    // layers (see updateSnapshot). This one replaces the snapshot
    // `primaryProject` came from.
    primaryProject = getPrimaryProject(
      typeScriptInstance,
      updateSnapshot(typeScriptInstance, anchorFileName, {
        ensurePrograms: true,
      }),
    );
  }
  if (!primaryProject) {
    return undefined;
  }
  const overriddenConfig = getOverriddenConfig(typeScriptInstance);
  if (cannotBeUsed(overriddenConfig)) {
    return undefined;
  }
  const primaryConfig = getPrimaryConfig(typeScriptInstance, primaryProject);
  if (
    typeScriptInstance.orphanProgram === undefined &&
    (overriddenConfig !== undefined || orphanRootFileNames.size > 0)
  ) {
    // A new process, in a build that compiled no file that would make it.
    createOrphanProgram(typeScriptInstance, primaryConfig, anchorFileName);
  }
  const { orphanProgram } = typeScriptInstance;
  if (orphanProgram !== undefined) {
    // No file may have been compiled in it this build to pick up a changed
    // config, a root that was dropped because its file is gone, or one that
    // restoreCachedFileLayers added.
    const snapshotBefore = typeScriptInstance.snapshot;
    const reconfigured = reconfigureOrphanProgram(
      typeScriptInstance,
      primaryConfig,
      anchorFileName,
      orphanProgram,
    );
    if (reconfigured.snapshot !== snapshotBefore) {
      const program = getOrphanProgram(
        typeScriptInstance,
        reconfigured.snapshot,
      )!;
      for (const rootFileName of orphanRootFileNames.values()) {
        reclassifyLinkedLibraryFiles(
          typeScriptInstance,
          orphanProgram.id,
          program,
          rootFileName,
        );
      }
    }
  }
  // `primaryProject` may belong to a snapshot that has been replaced since.
  const snapshot = typeScriptInstance.snapshot!;
  const primaryProgram = getPrimaryProgram(typeScriptInstance, snapshot)!;
  const orphanProjectProgram = getOrphanProgram(typeScriptInstance, snapshot);
  const graphProgram = orphanProjectProgram ?? primaryProgram;
  return {
    primaryProgram,
    graphProgram,
    primaryFilePaths:
      overriddenConfig !== undefined
        ? new Set<FilePath>()
        : getSourceFileNames(typeScriptInstance, primaryProgram).filePaths,
    primaryLinkedLibraryFilePaths:
      overriddenConfig !== undefined
        ? new Set<FilePath>()
        : getProjectFiles(typeScriptInstance, configFilePath, primaryProgram)
            .linkedLibraryFilePaths,
    projectFileNames: getProjectFiles(
      typeScriptInstance,
      orphanProjectProgram ? orphanProgram!.id : configFilePath,
      graphProgram,
    ).fileNames,
    sourceFilePaths: getSourceFileNames(typeScriptInstance, graphProgram)
      .filePaths,
  };
}

/**
 * Each file is checked in the program it's compiled in (see
 * prepareSnapshotForFile), so its diagnostics match a direct compile's.
 */
function getCheckProgram(
  {
    primaryFilePaths,
    primaryLinkedLibraryFilePaths,
    primaryProgram,
    graphProgram,
  }: RecheckPrograms,
  filePath: FilePath,
): Program {
  return primaryFilePaths.has(filePath) &&
    !primaryLinkedLibraryFilePaths.has(filePath)
    ? primaryProgram
    : graphProgram;
}

/**
 * By any instance of ts-loader: where two instances share a project, each
 * reports the files it compiled.
 */
function isCompiledByTSLoader(module: webpack.Module): boolean {
  return module.buildInfo?.tsLoaderInstance !== undefined;
}

interface FilesToRecheck {
  /** Canonical key -> the name to check the file under. */
  filesToCheck: Map<FilePath, string>;
  /** The files whose dependants are among them. */
  changed: readonly string[];
}

/** What a recheck starts from. */
interface RecheckChanges {
  changedFileNames: ReadonlySet<string>;
  watcherChangedFiles: ReadonlySet<string> | undefined;
  recheckEverything: boolean;
  /** See recheckChangedFiles. */
  changedBeforeRestore: readonly string[] | undefined;
}

/**
 * The files to check again. Also has webpack watch the project files that
 * it doesn't bundle.
 */
function collectFilesToRecheck(
  instance: TSInstance,
  compilation: webpack.Compilation,
  modulesByFile: ModulesByFile,
  { graphProgram, projectFileNames, sourceFilePaths }: RecheckPrograms,
  {
    changedFileNames,
    watcherChangedFiles,
    recheckEverything,
    changedBeforeRestore,
  }: RecheckChanges,
): FilesToRecheck {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const { resolvedFilePathCache } = typeScriptInstance;
  // A file compiled before its import's layer was hidden was checked with
  // the layer still there.
  const hiddenLayerPaths = [...typeScriptInstance.hiddenLayerPaths];
  typeScriptInstance.hiddenLayerPaths.clear();
  const watcherChangedFilePaths =
    watcherChangedFiles && toFilePaths(typeScriptInstance, watcherChangedFiles);

  forgetImportsNewFilesMaySatisfy(typeScriptInstance);
  const changed = [
    ...changedFileNames,
    ...(watcherChangedFilePaths ?? []),
    ...hiddenLayerPaths,
  ];
  const findDependants = (fileNames: readonly string[]) =>
    findTransitiveDependants(
      typeScriptInstance,
      graphProgram,
      fileNames,
      projectFileNames,
      sourceFilePaths,
    );
  const filesToCheck = findDependants(changed);

  // A `keepsStoredErrors` file (see restoreCachedFileLayers) is checked only
  // if what changed before it was restored reaches it: the first recheck
  // didn't have it to check.
  const reachedBeforeRestore =
    changedBeforeRestore && findDependants(changedBeforeRestore);
  for (const changedFileName of changedFileNames) {
    const changedFilePath = resolvedFilePathCache(changedFileName);
    if (
      typeScriptInstance.layeredFiles.get(changedFilePath)?.keepsStoredErrors
    ) {
      const projectFileName = reachedBeforeRestore?.get(changedFilePath);
      if (projectFileName === undefined) {
        filesToCheck.delete(changedFilePath);
      } else {
        filesToCheck.set(changedFilePath, projectFileName);
      }
    }
  }

  // Not where TypeScript has a file from ts-loader alone: an import of a
  // `.vue` file that a `declare module '*.vue'` answered when the file was
  // compiled would be answered by the `.vue` file's script here, and so
  // change type (see recordMissingImports).
  const recheckFilesWithErrors = !hasFileNotOnDisk(typeScriptInstance);
  for (const projectFileName of projectFileNames) {
    const projectFilePath = resolvedFilePathCache(projectFileName);
    const pending = instance.pendingDiagnostics.get(projectFilePath);
    const neverChecked = pending === undefined;
    const keepsStoredErrors =
      typeScriptInstance.layeredFiles.get(projectFilePath)?.keepsStoredErrors;
    // What fixes an error can be in a file this one doesn't import (a global
    // declaration, a module augmentation), which no search for dependants
    // finds. So a file with errors is checked again, as in classic ts-loader.
    const hasErrors =
      recheckFilesWithErrors &&
      pending !== undefined &&
      pending.errors.length > 0 &&
      !keepsStoredErrors;
    const fileModules = modulesByFile.get(
      getPendingModuleKey(
        instance,
        getCompiledFile(instance, projectFilePath) ?? {
          fileName: projectFileName,
        },
      ),
    );
    // A file that only other loaders bundle (a `.js` file of an `allowJs`
    // project, where the rule for ts-loader is for `.ts` files) is checked
    // by no loader call, so it is checked here, as an unbundled file is.
    const bundledWithoutTSLoader =
      fileModules !== undefined && !fileModules.some(isCompiledByTSLoader);
    if (fileModules !== undefined && !bundledWithoutTSLoader) {
      // A module webpack restored from its persistent cache was last checked
      // by an earlier process. Its errors may no longer hold, and a file it
      // reaches only through type-only imports may have changed since
      // without webpack seeing a reason to rebuild it.
      // Not a `keepsStoredErrors` file, which is settled above.
      if (
        recheckEverything ||
        hasErrors ||
        (neverChecked &&
          !keepsStoredErrors &&
          fileModules.some(fileModule =>
            isRestoredModuleOfInstance(
              compilation,
              fileModule,
              instance.loaderOptions,
            ),
          ))
      ) {
        filesToCheck.set(projectFilePath, projectFileName);
      }
      continue;
    }
    if (!bundledWithoutTSLoader) {
      // No loader call ever registers an unbundled file with webpack's
      // watcher, so its edits would otherwise never trigger a rebuild.
      const watchableFileName = toWatchableFileName(
        typeScriptInstance,
        path.normalize(projectFileName),
      );
      if (watchableFileName !== undefined) {
        compilation.fileDependencies.add(watchableFileName);
      }
    }
    if (
      recheckEverything ||
      !watcherChangedFilePaths ||
      watcherChangedFilePaths.has(projectFilePath) ||
      hasErrors ||
      // A file created since the last build that the config includes.
      // Nothing watched it yet, so the watcher didn't report it.
      neverChecked
    ) {
      filesToCheck.set(projectFilePath, projectFileName);
    }
  }
  return { filesToCheck, changed };
}

function recordRecheckDiagnostics(
  instance: TSInstance,
  context: string,
  modulesByFile: ModulesByFile,
  programs: RecheckPrograms,
  filesToCheck: ReadonlyMap<FilePath, string>,
) {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const { all, api } = typeScriptInstance;
  const checks = [...filesToCheck];
  const checkDiagnostics = batchInChunks(
    api,
    checks.map(([filePath, fileName]) => {
      const program = getCheckProgram(programs, filePath);
      return all(
        program.getSyntacticDiagnostics.gen(fileName),
        program.getSemanticDiagnostics.gen(fileName),
      );
    }),
  );
  checks.forEach(([filePath, fileName], index) => {
    const diagnostics = checkDiagnostics[index].flat();
    recordMissingImports(typeScriptInstance, filePath, diagnostics);

    instance.pendingDiagnostics.set(
      filePath,
      buildCheckedFileDiagnostics(
        instance,
        context,
        modulesByFile,
        filePath,
        fileName,
        diagnostics,
      ),
    );
  });
}

/**
 * What the check at the end of the build found for a file: its errors, on
 * the file's module, with the name and the resource they are stored under.
 * A file a loader call compiled stays as its compile reported it:
 * TypeScript's name for it may be one nobody can open, and its module is not
 * always found by that name.
 */
function buildCheckedFileDiagnostics(
  instance: TSInstance,
  context: string,
  modulesByFile: ModulesByFile,
  filePath: FilePath,
  fileName: string,
  diagnostics: readonly Diagnostic[],
): PendingTypeScriptDiagnostics {
  const compiled = getCompiledFile(instance, filePath);
  const checked = {
    fileName: compiled?.fileName ?? fileName,
    resource: compiled?.resource,
  };
  return {
    ...checked,
    errors: buildTypeScriptErrors(
      instance,
      diagnostics,
      context,
      getErrorModule(
        modulesByFile.get(getPendingModuleKey(instance, checked)) ?? [],
        instance.loaderOptions,
      ),
      { displayFileName: compiled?.fileName },
    ),
  };
}

/**
 * How a loader call last compiled the file, if one did. Its layer knows as
 * well as its stored errors, which are dropped while the file is in neither
 * the build nor the program: webpack can bring its module back from its
 * cache without compiling it again.
 */
function getCompiledFile(
  instance: TSInstance,
  filePath: FilePath,
): Pick<PendingTypeScriptDiagnostics, 'fileName' | 'resource'> | undefined {
  const pending = instance.pendingDiagnostics.get(filePath);
  if (pending?.resource !== undefined) {
    return pending;
  }
  const layeredFile = instance.typeScriptApiInstance.layeredFiles.get(filePath);
  return (
    layeredFile && {
      fileName: layeredFile.displayFileName,
      resource: layeredFile.resource,
    }
  );
}

/**
 * Emits the declarations that may have changed: a dependant's can change
 * with the types it imports, so every rechecked file is emitted again, along
 * with the files compiled this build and those not emitted yet.
 */
function recordStaleDeclarationFiles(
  instance: TSInstance,
  context: string,
  modulesByFile: ModulesByFile,
  programs: RecheckPrograms,
  changedFileNames: ReadonlySet<string>,
  filesToCheck: ReadonlyMap<FilePath, string>,
) {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const { layeredFiles, resolvedFilePathCache } = typeScriptInstance;
  const { primaryProgram, graphProgram } = programs;
  const compilerOptions = graphProgram.getCompilerOptions();
  // Recorded declarations were emitted with the options of the time; a
  // tsconfig.json change can move or reword all of them, or turn them off.
  const declarationOptions = JSON.stringify(compilerOptions);
  if (instance.declarationOptions !== declarationOptions) {
    instance.pendingDeclarationFiles.clear();
    instance.declarationOptions = declarationOptions;
  }
  if (!compilerOptions.declaration && !compilerOptions.composite) {
    return;
  }
  const declarationFilePathRegex = compilerOptions.allowJs
    ? constants.dtsTsTsxJsJsxRegex
    : constants.dtsTsTsxRegex;
  const changedFilePaths = toFilePaths(typeScriptInstance, changedFileNames);
  const staleFileNames = new Map<Program, string[]>([
    [primaryProgram, []],
    [graphProgram, []],
  ]);
  for (const projectFileName of programs.projectFileNames) {
    if (!declarationFilePathRegex.test(projectFileName)) {
      continue;
    }
    const projectFilePath = resolvedFilePathCache(projectFileName);
    if (
      // A block is a part of a file whose script has the declarations.
      layeredFiles.get(projectFilePath)?.blockName === undefined &&
      (changedFilePaths.has(projectFilePath) ||
        filesToCheck.has(projectFilePath) ||
        !instance.pendingDeclarationFiles.has(projectFilePath))
    ) {
      staleFileNames
        .get(getCheckProgram(programs, projectFilePath))!
        .push(projectFileName);
    }
  }
  for (const [program, fileNames] of staleFileNames) {
    recordDeclarationFiles(
      instance,
      context,
      modulesByFile,
      program,
      fileNames,
    );
  }
}

/**
 * Drops the stored diagnostics and declaration files of files that are
 * neither in the program nor a webpack module any more (e.g. deleted).
 *
 * A file that only other loaders bundle goes when it leaves the program,
 * though it is still a module: it was only checked as a project file (see
 * collectFilesToRecheck), and nothing checks it again. Its module in this
 * build keeps the errors it was given, so they are taken off it too.
 */
function forgetGoneFiles(
  instance: TSInstance,
  compilation: webpack.Compilation,
  modulesByFile: ModulesByFile,
  sourceFilePaths: ReadonlySet<FilePath>,
) {
  const isGone = (filePath: FilePath, moduleKey = filePath) =>
    !sourceFilePaths.has(filePath) &&
    !modulesByFile.get(moduleKey)?.some(isCompiledByTSLoader);
  for (const [filePath, pending] of instance.pendingDiagnostics) {
    if (isGone(filePath, getPendingModuleKey(instance, pending))) {
      instance.pendingDiagnostics.delete(filePath);
    }
  }
  for (const filePath of instance.pendingDeclarationFiles.keys()) {
    if (isGone(filePath)) {
      instance.pendingDeclarationFiles.delete(filePath);
    }
  }
  const modulesOfGoneFiles: webpack.Module[] = [];
  for (const [filePath, fileModules] of modulesByFile) {
    if (
      !sourceFilePaths.has(filePath) &&
      !fileModules.some(isCompiledByTSLoader)
    ) {
      modulesOfGoneFiles.push(...fileModules);
    }
  }
  removeTSLoaderErrorsOfModules(
    compilation,
    modulesOfGoneFiles,
    instance.loaderOptions,
  );
}

/**
 * `api.batch` for any number of requests, a chunk at a time, which bounds
 * the size of each batched request and of its response. `batch` also takes
 * its requests as arguments, and Node.js can't pass much over 100,000 of
 * those.
 */
function batchInChunks<Request extends AnyAPIRequestGenerator>(
  api: API,
  requests: readonly Request[],
  chunkSize = 1000,
): ExecutedGeneratorsResults<Request[]> {
  const results: unknown[] = [];
  for (let start = 0; start < requests.length; start += chunkSize) {
    results.push(...api.batch(...requests.slice(start, start + chunkSize)));
  }
  return results as ExecutedGeneratorsResults<Request[]>;
}

/**
 * Keeps what TypeScript was given of the file in the module's `buildInfo`,
 * and so in webpack's persistent cache, if TypeScript can't read it from
 * disk - see restoreCachedFileLayers.
 */
function keepFileLayerWithModule(
  { layeredFiles }: TypeScriptInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  filePath: FilePath,
  cachedFileLayer: CachedFileLayer,
) {
  const buildInfo = loaderContext._module?.buildInfo;
  if (buildInfo !== undefined && layeredFiles.get(filePath)?.differsFromDisk) {
    buildInfo.tsLoaderFileLayer = cachedFileLayer;
  }
}

/**
 * Gives TypeScript again the files it can't read from disk (a `.vue` file's
 * script, a file another loader changed first) whose modules webpack took
 * from its persistent cache without running the loaders. A process that
 * didn't compile them has nothing else of them: an import of one was not
 * found (TS2307), or got the types of the text on disk.
 *
 * After the recheck, and followed by another, so that the files that import
 * them are checked as in a build that compiles everything, where a file is
 * compiled before the ones it imports: only an importer whose import was
 * not found is checked again (see recordMissingImports), and one that a
 * `declare module '*.vue'` answers keeps the declared type.
 *
 * In two steps, by `madeUpNames`. A file that is on disk under its own name
 * is checked in every new process, like any other whose module comes from
 * the cache (see collectFilesToRecheck): something it reaches may have
 * changed without webpack compiling anything for it. The first recheck had
 * the text on disk for it, so it is checked again with its own.
 *
 * A file of a name ts-loader made up (a Vue block, an added suffix) is
 * restored after those, and is itself checked only if what changed in this
 * build reaches it, as in any rebuild. Otherwise it has the errors of the
 * build that compiled it stored with its module, and here it would be
 * checked with every other restored file there, which that build may have
 * compiled after it: its import of a `.vue` file would swap types likewise.
 *
 * Returns false if there was nothing to restore.
 */
function restoreCachedFileLayers(
  instance: TSInstance,
  compilation: webpack.Compilation,
  madeUpNames: boolean,
): boolean {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const { resolvedFilePathCache } = typeScriptInstance;
  if (cannotBeUsed(getOverriddenConfig(typeScriptInstance))) {
    return false;
  }
  const restoredFiles: ModuleFile[] = [];
  compilation.modules.forEach(module => {
    const { resource, buildInfo } = module as webpack.NormalModule;
    const cachedFileLayer: CachedFileLayer | undefined =
      buildInfo?.tsLoaderFileLayer;
    if (
      !resource ||
      cachedFileLayer === undefined ||
      !isModuleOfInstance(module, instance.loaderOptions) ||
      wasModuleBuilt(compilation, module)
    ) {
      return;
    }
    const { fileName, resourcePath, blockName, contents, directImports } =
      cachedFileLayer;
    const restoredFile = getModuleFile(
      instance,
      fileName,
      resourcePath,
      blockName,
      resource,
    );
    const { filePath } = restoredFile;
    const hasMadeUpName =
      filePath !== resolvedFilePathCache(restoredFile.resourcePath);
    if (
      hasMadeUpName !== madeUpNames ||
      typeScriptInstance.layeredFiles.has(filePath)
    ) {
      return;
    }
    // As its compile left them: an import of a `.vue` file that a
    // declaration answered then would resolve to the restored file now.
    if (directImports !== undefined) {
      typeScriptInstance.directImportsCache.set(filePath, directImports);
    }
    stageFileLayer(
      typeScriptInstance,
      {
        ...restoredFile,
        compiledAs: {
          ...restoredFile.compiledAs,
          keepsStoredErrors: madeUpNames,
        },
      },
      contents,
    );
    restoredFiles.push(restoredFile);
  });
  if (restoredFiles.length === 0) {
    return false;
  }

  // One update for them all: each costs time that grows with the project.
  const snapshot = replaceSnapshot(typeScriptInstance, {
    ensurePrograms: true,
  });
  const primaryProject = getPrimaryProject(typeScriptInstance, snapshot);
  const primaryProgram = primaryProject?.program;
  const primaryConfig = getPrimaryConfig(typeScriptInstance, primaryProject);
  for (const { apiFileName, filePath, forceSyntheticRoot } of restoredFiles) {
    if (
      // As prepareSnapshotForFile has it.
      !isCompiledInPrimaryProgram(
        typeScriptInstance,
        primaryProgram,
        forceSyntheticRoot,
        program =>
          hasFileToEmit(
            typeScriptInstance,
            typeScriptInstance.configFilePath,
            program,
            apiFileName,
          ),
      )
    ) {
      // The recheck makes the synthetic program of them, or adds them to it.
      addOrphanRoot(
        typeScriptInstance,
        primaryConfig,
        apiFileName,
        forceSyntheticRoot,
      );
    }
    // What the first recheck found of one was of the text on disk.
    instance.pendingDiagnostics.delete(filePath);
    // So that the recheck checks the files that import it.
    typeScriptInstance.changedFilesThisBuild.add(apiFileName);
  }
  return true;
}

/**
 * Whether the program has the file as one it emits: not as a linked
 * package's file that is no root of it - see isLinkedLibraryFile.
 */
function hasFileToEmit(
  typeScriptInstance: TypeScriptInstance,
  projectKey: string,
  program: Program,
  fileName: string,
): boolean {
  return (
    getSourceFileNames(typeScriptInstance, program).filePaths.has(
      typeScriptInstance.resolvedFilePathCache(fileName),
    ) && !isLinkedLibraryFile(typeScriptInstance, projectKey, program, fileName)
  );
}

/**
 * The path of a module's file, as a loader has it in `resourcePath`.
 * `resource` is not one: a query and a fragment can follow the path in it,
 * and webpack writes a `#` of the path as `\0#`.
 */
function getModuleResourcePath(module: webpack.Module): string | undefined {
  const { resource, resourceResolveData } = module as webpack.NormalModule;
  if (!resource) {
    return undefined;
  }
  const resolvedPath = resourceResolveData?.path;
  if (typeof resolvedPath === 'string' && resolvedPath !== '') {
    return resolvedPath;
  }
  // As webpack's parseResource: up to the first `?` or `#` that no `\0`
  // escapes.
  const escapedPath = /^(?:\0.|[^?#\0])*/.exec(resource)![0];
  return escapedPath.replace(/\0(.)/g, '$1');
}

/**
 * Makes roots of the synthetic program again of the files that need to be
 * (see prepareSnapshotForFile) whose modules webpack took from its
 * persistent cache without running the loaders. It is a file's compile that
 * makes it a root, and a new process compiles none of these: such a file was
 * in no program, or in the primary one as an external library's file, so it
 * was not checked, and what it declares was missing for the files that are.
 *
 * For the files TypeScript reads from disk: restoreCachedFileLayers does the
 * same for the others. After the recheck, which gives the programs to ask,
 * and followed by another, which makes the synthetic program of the roots.
 *
 * Returns false if no file became a root.
 */
function restoreOrphanRoots(
  instance: TSInstance,
  compilation: webpack.Compilation,
): boolean {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const { snapshot, orphanProgram, orphanRootFileNames } = typeScriptInstance;
  if (
    snapshot === undefined ||
    cannotBeUsed(getOverriddenConfig(typeScriptInstance))
  ) {
    return false;
  }
  const primaryProject = getPrimaryProject(typeScriptInstance, snapshot);
  const primaryProgram = primaryProject?.program;
  const orphanProjectProgram = getOrphanProgram(typeScriptInstance, snapshot);
  let primaryConfig: ParsedCommandLine | undefined;
  let restored = false;
  compilation.modules.forEach(module => {
    const { buildInfo } = module as webpack.NormalModule;
    const resourcePath = getModuleResourcePath(module);
    if (
      resourcePath === undefined ||
      buildInfo?.tsLoaderFileLayer !== undefined ||
      !isModuleOfInstance(module, instance.loaderOptions) ||
      wasModuleBuilt(compilation, module)
    ) {
      return;
    }
    const fileName = path.normalize(resourcePath);
    const filePath = typeScriptInstance.resolvedFilePathCache(fileName);
    const forceSyntheticRoot = needsSyntheticRoot(
      instance.loaderOptions,
      fileName,
    );
    if (
      orphanRootFileNames.has(filePath) ||
      isCompiledInPrimaryProgram(
        typeScriptInstance,
        primaryProgram,
        forceSyntheticRoot,
        program =>
          hasFileToEmit(
            typeScriptInstance,
            typeScriptInstance.configFilePath,
            program,
            fileName,
          ),
      ) ||
      // In the synthetic program through a root's import, as
      // ensureOrphanProgram leaves it.
      (!forceSyntheticRoot &&
        orphanProgram !== undefined &&
        orphanProjectProgram !== undefined &&
        hasFileToEmit(
          typeScriptInstance,
          orphanProgram.id,
          orphanProjectProgram,
          fileName,
        ))
    ) {
      return;
    }
    primaryConfig ??= getPrimaryConfig(typeScriptInstance, primaryProject);
    const rootCount = orphanRootFileNames.size;
    addOrphanRoot(
      typeScriptInstance,
      primaryConfig,
      fileName,
      forceSyntheticRoot,
    );
    if (orphanRootFileNames.size > rootCount) {
      restored = true;
      // So that the recheck checks the files that import it.
      typeScriptInstance.changedFilesThisBuild.add(fileName);
    }
  });
  return restored;
}

/**
 * Forgets the blocks their `.vue` file no longer has. Nothing compiles such
 * a block again, and nothing says it has gone, so it would stay a file of
 * the program for good.
 *
 * A block is only certain to have gone when the module of the file itself
 * (vue-loader's, whose resource has no query) was built in this compilation
 * and no module asks for the block. One whose file is merely out of the
 * build is kept: webpack can bring its module back from its cache without
 * running the loaders, and nothing would give TypeScript its text again.
 */
export function forgetRemovedBlocks(
  instance: TSInstance,
  compilation: webpack.Compilation,
) {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const blockLayers: [FilePath, FileLayer][] = [];
  for (const layer of typeScriptInstance.layeredFiles) {
    if (layer[1].blockName !== undefined) {
      blockLayers.push(layer);
    }
  }
  if (blockLayers.length === 0) {
    return;
  }
  const toBlockKey = (resourcePath: string, blockName: string) =>
    `${instance.resolvedFilePathCache(resourcePath)}?${blockName}`;
  const requestedBlocks = new Set<string>();
  const builtFiles = new Set<FilePath>();
  // A module that has been concatenated into another is still listed here.
  compilation.modules.forEach(module => {
    const { resource } = module as webpack.NormalModule;
    if (resource === undefined) {
      return;
    }
    const queryStart = resource.indexOf('?');
    if (queryStart === -1) {
      if (wasModuleBuilt(compilation, module)) {
        builtFiles.add(instance.resolvedFilePathCache(resource));
      }
      return;
    }
    const blockName = getVueBlockName(resource.slice(queryStart));
    if (blockName !== undefined) {
      requestedBlocks.add(toBlockKey(resource.slice(0, queryStart), blockName));
    }
  });
  for (const [layerKey, blockLayer] of blockLayers) {
    const { resourcePath, blockName } = blockLayer;
    if (
      !builtFiles.has(instance.resolvedFilePathCache(resourcePath)) ||
      requestedBlocks.has(toBlockKey(resourcePath, blockName!))
    ) {
      continue;
    }
    hideFileLayer(typeScriptInstance, layerKey, blockLayer);
    instance.pendingDiagnostics.delete(layerKey);
  }
}

/**
 * A file TypeScript can only get from ts-loader (a virtual module) isn't
 * there for an importer compiled before it, whose import fails and so isn't
 * in its import list. Dropping that list has the importer found as a
 * dependant of the new file, and checked again.
 */
function forgetImportsNewFilesMaySatisfy(
  typeScriptInstance: TypeScriptInstance,
) {
  if (!typeScriptInstance.layerOnlyFileAdded) {
    return;
  }
  typeScriptInstance.layerOnlyFileAdded = false;
  for (const filePath of typeScriptInstance.filesWithMissingImports) {
    typeScriptInstance.directImportsCache.delete(filePath);
  }
}

/**
 * TS2307 and TS2792, "Cannot find module", and TS2882, the same for an
 * import of nothing but the file's side effects.
 */
const missingImportDiagnosticCodes = [2307, 2792, 2882];

/**
 * Only an import that was an error counts. One that an ambient declaration
 * answers (`declare module '*.vue'`) has no file either, but checking its
 * importer again would swap the declared type for the layered file's.
 */
function recordMissingImports(
  typeScriptInstance: TypeScriptInstance,
  filePath: FilePath,
  diagnostics: readonly Diagnostic[],
) {
  if (
    diagnostics.some(diagnostic =>
      missingImportDiagnosticCodes.includes(diagnostic.code),
    )
  ) {
    typeScriptInstance.filesWithMissingImports.add(filePath);
  } else {
    typeScriptInstance.filesWithMissingImports.delete(filePath);
  }
}

/**
 * Errors about where `tsc` would write its output (TS5011, TS5055, TS5056,
 * TS6059). ts-loader hands its output to webpack instead, and classic
 * didn't report them when type checking. (transpileOnly does report them,
 * all but TS5011.)
 */
const emitLayoutDiagnosticCodes = [
  commonSourceDirectoryDiagnosticCode,
  5055,
  5056,
  6059,
];

/**
 * Records compiler option errors (e.g. a removed option). They belong to no
 * source file, so no per-file call returns them; classic reported them via
 * `getCompilerOptionsDiagnostics`. They go on the compilation, not a module:
 * webpack keeps a module's errors until that module is rebuilt.
 *
 * `getGlobalDiagnostics()` is deliberately not called: it checks the whole
 * program (about 200ms per rebuild of a 300-file project).
 */
export function recordProgramDiagnostics(
  instance: TSInstance,
  compilation: webpack.Compilation,
) {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const { snapshot, configFilePath } = typeScriptInstance;
  const { transpileOnly } = instance.loaderOptions;
  // What the errors are read from; they only change when it does.
  const source = transpileOnly ? typeScriptInstance.transpileConfig : snapshot;
  if (source === undefined) {
    return;
  }

  if (typeScriptInstance.programErrorsSource !== source) {
    typeScriptInstance.programErrors = buildTypeScriptErrors(
      instance,
      transpileOnly
        ? (typeScriptInstance.transpileConfigDiagnostics ?? [])
        : getTypeCheckProgramDiagnostics(snapshot!, typeScriptInstance),
      compilation.compiler.context,
      undefined,
      { fallbackFile: configFilePath },
    );
    typeScriptInstance.programErrorsSource = source;
  }

  // Set every build: forgetGoneFiles drops entries for files that are
  // neither a module nor a source file.
  const key = instance.resolvedFilePathCache(configFilePath);
  const errors = [
    ...(typeScriptInstance.programErrors ?? []),
    ...(transpileOnly
      ? []
      : getUnreportedConfigErrors(instance, compilation, snapshot!)),
  ];
  if (errors.length > 0) {
    instance.pendingDiagnostics.set(key, { fileName: configFilePath, errors });
  } else {
    instance.pendingDiagnostics.delete(key);
  }
}

/**
 * The errors of a config that can't be used, for a build in which no file
 * was compiled. It is a file's compile that reports them (see
 * failWithConfigErrors), and the errors stored for files are not reported
 * while the config has its own (see forgetStoredFileErrors).
 */
function getUnreportedConfigErrors(
  instance: TSInstance,
  compilation: webpack.Compilation,
  snapshot: Snapshot,
): webpack.WebpackError[] {
  const typeScriptInstance = instance.typeScriptApiInstance;
  const { configFilePath } = typeScriptInstance;
  const diagnostics = getPrimaryConfigErrors(
    typeScriptInstance,
    getPrimaryProgram(typeScriptInstance, snapshot),
  );
  return diagnostics.length === 0 ||
    hasModuleErrorNaming(compilation, configFilePath, instance.loaderOptions)
    ? []
    : buildTypeScriptErrors(
        instance,
        diagnostics,
        compilation.compiler.context,
        undefined,
        { fallbackFile: configFilePath },
      );
}

function getTypeCheckProgramDiagnostics(
  snapshot: Snapshot,
  typeScriptInstance: TypeScriptInstance,
): Diagnostic[] {
  // With config overrides, the synthetic program is the one with the
  // overridden options.
  const program =
    typeScriptInstance.configOverrides === undefined
      ? getPrimaryProgram(typeScriptInstance, snapshot)
      : getOrphanProgram(typeScriptInstance, snapshot);
  // A config that fails to parse is already reported as a hard failure.
  if (!program || getConfigFileParsingDiagnostics(program).length > 0) {
    return [];
  }
  return program
    .getProgramDiagnostics()
    .filter(diagnostic => !emitLayoutDiagnosticCodes.includes(diagnostic.code));
}

/**
 * A project file (api-facing name) that still exists on disk, taken from the
 * instance's current, pre-refresh snapshot, or from the config if it has
 * none - see findRecheckAnchor.
 */
function findExistingProjectFile(
  typeScriptInstance: TypeScriptInstance,
): string | undefined {
  const { snapshot, configFilePath } = typeScriptInstance;
  // With config overrides the project opened from tsconfig.json isn't the
  // one compiled, and under `context` it may hold no files at all.
  const config =
    snapshot === undefined
      ? parseProjectConfig(typeScriptInstance)
      : getOverriddenConfig(typeScriptInstance);
  const program = snapshot && getPrimaryProgram(typeScriptInstance, snapshot);
  const fileNames =
    config?.fileNames ??
    (program &&
      getProjectFiles(typeScriptInstance, configFilePath, program).fileNames);
  return fileNames?.find(fileName => fs.existsSync(fileName));
}

/**
 * Every project file that directly or transitively imports a file in
 * `changedFileNames`, by its canonical key, in the order a breadth-first
 * search finds them (within a level, the project's order).
 */
function findTransitiveDependants(
  typeScriptInstance: TypeScriptInstance,
  program: Program,
  changedFileNames: readonly string[],
  projectFileNames: readonly string[],
  sourceFilePaths: ReadonlySet<FilePath>,
): Map<FilePath, string> {
  // Importers by imported file, as indexes into `projectFileNames`. Keyed by
  // canonical key: resolved imports are OS-native and those names aren't,
  // so by name multi-hop dependants were missed on Windows.
  const importers = new Map<FilePath, number[]>();
  getCachedDirectResolvedImports(
    typeScriptInstance,
    program,
    projectFileNames,
    sourceFilePaths,
  ).forEach((directImports, index) => {
    for (const importedFileName of directImports) {
      getOrCreate(
        importers,
        typeScriptInstance.resolvedFilePathCache(importedFileName),
        () => [],
      ).push(index);
    }
  });

  const dependants = new Map<FilePath, string>();
  const found = new Set<number>();
  // Changed files can also be found as dependants: one that imports another
  // changed file may have been checked against its old content.
  let frontier: Iterable<FilePath> = toFilePaths(
    typeScriptInstance,
    changedFileNames,
  );
  for (;;) {
    const level: number[] = [];
    for (const filePath of frontier) {
      for (const index of importers.get(filePath) ?? []) {
        if (!found.has(index)) {
          found.add(index);
          level.push(index);
        }
      }
    }
    if (level.length === 0) {
      return dependants;
    }
    const nextFrontier: FilePath[] = [];
    for (const index of level.sort((a, b) => a - b)) {
      const filePath = typeScriptInstance.resolvedFilePathCache(
        projectFileNames[index],
      );
      dependants.set(filePath, projectFileNames[index]);
      nextFrontier.push(filePath);
    }
    frontier = nextFrontier;
  }
}

/**
 * The file webpack should watch for `fileName`. A layer's own name can be one
 * that only TypeScript knows (see toApiFacingFileName): watched, it is
 * reported as removed on the next rebuild, and TypeScript told to forget it.
 *
 * `undefined` for the name of a layer whose file has been removed, which an
 * import still resolves to until the layer is hidden (see updateSnapshot):
 * there is nothing to watch.
 */
function toWatchableFileName(
  typeScriptInstance: TypeScriptInstance,
  fileName: string,
): string | undefined {
  const filePath = typeScriptInstance.resolvedFilePathCache(fileName);
  const layeredFile = typeScriptInstance.layeredFiles.get(filePath);
  if (layeredFile !== undefined) {
    return layeredFile.resourcePath;
  }
  return typeScriptInstance.unsentRemovedLayerPaths.has(filePath)
    ? undefined
    : fileName;
}

function toFilePaths(
  { resolvedFilePathCache }: TypeScriptInstance,
  fileNames: Iterable<string>,
): Set<FilePath> {
  const filePaths = new Set<FilePath>();
  for (const fileName of fileNames) {
    filePaths.add(resolvedFilePathCache(fileName));
  }
  return filePaths;
}

/**
 * Called from the end-of-build recheck, not per compiled file: an allowJs
 * .js file never reaches the loader, and emitting every project file on
 * each loader call took a 300-file build with `declaration` from 1.2s to 16s.
 */
function recordDeclarationFiles(
  instance: TSInstance,
  context: string,
  modulesByFile: ModulesByFile,
  program: Program,
  fileNames: readonly string[],
) {
  const declarationEmits = batchInChunks(
    instance.typeScriptApiInstance.api,
    fileNames.map(fileName => program.getDeclarationEmit.gen([fileName])),
  );
  fileNames.forEach((fileName, index) => {
    const filePath = instance.resolvedFilePathCache(fileName);
    const { outputFiles, diagnostics } = declarationEmits[index];
    instance.pendingDeclarationFiles.set(filePath, {
      files: [...outputFiles].map(
        ([declarationFileName, declarationOutputFile]) => ({
          fileName: declarationFileName,
          text: declarationOutputFile.text,
        }),
      ),
      errors: buildCheckedFileDiagnostics(
        instance,
        context,
        modulesByFile,
        filePath,
        fileName,
        diagnostics,
      ).errors,
    });
  });
}
