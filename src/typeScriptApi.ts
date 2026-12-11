import * as fs from 'fs';
import * as path from 'path';
import type * as webpack from 'webpack';
import type {
  AnyAPIRequestGenerator,
  API,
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
  carryToNewProcess,
  createFileLayers,
  forgetSeenOnDisk,
  getFileLayer,
  getFileLayers,
  getOwedToSnapshot,
  getRemovedFileLayer,
  hasFileLayer,
  isOwedHiding,
  isSeenOnDisk,
  markSentToSnapshot,
  removeFileLayer,
  setFileLayer,
  wasEverLayered,
} from './fileLayers';
import {
  buildTypeScriptErrors,
  isModuleOfInstance,
  reportLoaderErrors,
} from './diagnostics';
import type {
  CachedFileLayer,
  ConfigOverrides,
  FileLayer,
  InputFiles,
  LoaderOptions,
  ProjectFiles,
  SourceFileNames,
  SyntheticProgram,
  TypeScriptEmit,
  TypeScriptInstance,
  TypeScriptProcessState,
  TSInstance,
  ResolvedFilePathCache,
  FilePath,
} from './types';
import {
  addConfigDependency,
  getOrCreate,
  isInNodeModules,
  parseResource,
  toContentVersionTag,
  toForwardSlashPath,
  wasModuleBuilt,
} from './loaderUtils';
import {
  haveProjectDirectoriesChanged,
  isInDirectory,
} from './projectDirectories';
import { getTranspileOnlyEmit } from './transpileOnly';
import { loadTypeScriptApiModule } from './typeScriptApiModule';

export function createTypeScriptInstance(
  loaderOptions: LoaderOptions,
  configFilePath: string,
  useCaseSensitiveFileNames: boolean,
  resolvedFilePathCache: ResolvedFilePathCache,
  outputPath: string | undefined,
  inputFiles: InputFiles,
): TypeScriptInstance {
  return {
    ...createProcessState(loaderOptions.compiler, useCaseSensitiveFileNames),
    resolvedFilePathCache,
    configFilePath: path.resolve(configFilePath),
    configOverrides: getConfigOverrides(loaderOptions),
    useCaseSensitiveFileNames,
    outputPath,
    inputFiles,
    orphanRootFileNames: new Map(),
    removedWatchedFiles: new Set(),
    virtualResourcePaths: new Set(),
    changedFilesThisBuild: new Set(),
  };
}

/** Starts a `tsgo` process, with what ts-loader keeps for one. */
function createProcessState(
  compilerPackage: string,
  useCaseSensitiveFileNames: boolean,
): TypeScriptProcessState {
  const typeScriptApiModule = loadTypeScriptApiModule(compilerPackage);
  // No `fs` callbacks: the API reads disk directly, with webpack's content
  // layered on top per file (see layerFileContents). Case sensitivity is
  // passed explicitly so the API agrees with `resolvedFilePathCache`.
  const api = new typeScriptApiModule.API({ useCaseSensitiveFileNames });

  return {
    api,
    closedWithCompiler: undefined,
    all: typeScriptApiModule.all,
    flattenDiagnosticMessage: typeScriptApiModule.flattenDiagnosticMessage,
    sortAndDeduplicateDiagnostics:
      typeScriptApiModule.sortAndDeduplicateDiagnostics,
    createFileSystemLayer: typeScriptApiModule.createFileSystemLayer,
    overriddenConfig: undefined,
    transpileConfig: undefined,
    transpileConfigDiagnostics: undefined,
    configFileNames: undefined,
    snapshot: undefined,
    orphanProgram: undefined,
    orphanProgramParams: undefined,
    recheckWithoutSnapshot: false,
    recheckEverything: false,
    fileLayers: createFileLayers(),
    hiddenLayerPaths: new Set(),
    dependencyVersionTags: new Map(),
    primaryProjectOpened: false,
    pendingInvalidation: true,
    pendingChangedFiles: undefined,
    pendingRemovedFiles: undefined,
    directImportsCache: new Map(),
    filesWithMissingImports: new Set(),
    layerOnlyFileAdded: false,
    projectDirectories: undefined,
    projectFilesCache: new Map(),
    watcherChangedFiles: undefined,
    programErrorsSource: undefined,
    programErrors: undefined,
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

export function parseProjectConfig(
  typeScriptInstance: TypeScriptInstance,
): ParsedCommandLine {
  return (
    getOverriddenConfig(typeScriptInstance) ??
    typeScriptInstance.api.parseConfigFile(typeScriptInstance.configFilePath)
  );
}

/** `undefined` unless `compilerOptions` or `context` is set. */
export function getOverriddenConfig(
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
    instance.api.transpileModule('', {});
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
export function restartTypeScriptApiIfLayeredFileIsGone(instance: TSInstance) {
  if (!instance.pendingInvalidation) {
    return;
  }
  if (instance.snapshot === undefined) {
    // Nothing has been sent yet: enough not to send it.
    forgetMissingFileLayers(instance);
    return;
  }
  const { fileLayers, inputFiles } = instance;
  if (
    [...getFileLayers(fileLayers)].some(([, layeredFile]) =>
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
  if (instance.closedWithCompiler) {
    replaceTypeScriptApi(instance, true);
  }
}

/**
 * In place: what is not a process's own (see TypeScriptProcessState) stays
 * as it is.
 */
function replaceTypeScriptApi(instance: TSInstance, afterDeath: boolean) {
  closeTypeScriptApi(instance);
  // A dead process may be why a removal was never passed on.
  forgetRemovedFileLayers(instance, instance.pendingRemovedFiles);
  // The synthetic program is made again from its roots, by the next orphan
  // file compiled or by the end-of-build recheck. The roots that are gone,
  // which would be errors in it, are dropped here.
  forgetMissingFileLayers(instance);
  const fileLayers = carryToNewProcess(instance.fileLayers);
  const processState: TypeScriptProcessState = {
    ...createProcessState(
      instance.loaderOptions.compiler,
      instance.useCaseSensitiveFileNames,
    ),
    recheckWithoutSnapshot:
      instance.snapshot !== undefined || instance.recheckWithoutSnapshot,
    recheckEverything: afterDeath || instance.recheckEverything,
    fileLayers,
  };
  Object.assign(instance, processState);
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
    const config = getTranspileConfig(instance);
    if (config.errors.length > 0) {
      return failWithConfigErrors(instance, loaderContext, config.errors);
    }
    return getTranspileOnlyEmit(instance, loaderContext, {
      fileName,
      apiFileName: defaultApiFileName,
      isBlock: blockName !== undefined,
      contents,
      compilerOptions: config.options,
    });
  }

  restartTypeScriptApiIfLayeredFileIsGone(instance);
  const moduleFile = getModuleFile(
    instance,
    fileName,
    loaderContext.resourcePath,
    blockName,
    loaderContext.resource,
  );
  const { apiFileName, filePath } = moduleFile;
  const overriddenConfig = getOverriddenConfig(instance);
  if (cannotBeUsed(overriddenConfig)) {
    return failWithConfigErrors(
      instance,
      loaderContext,
      overriddenConfig.errors,
      apiFileName,
    );
  }
  const { snapshot, syntheticProgramId } = prepareSnapshotForFile(
    instance,
    moduleFile,
    contents,
  );

  // Prefer the project ts-loader explicitly resolved over the API's own
  // nearest-tsconfig auto-discovery, which can pick an unrelated
  // tsconfig.json that happens to sit closer to `fileName` on disk.
  const configuredProject = syntheticProgramId
    ? snapshot.getProject(syntheticProgramId)
    : getPrimaryProject(instance, snapshot);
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
  ] = instance.api.batch(
    program.getSyntacticDiagnostics.gen(apiFileName),
    program.getJavaScriptEmit.gen([apiFileName]),
    program.getSemanticDiagnostics.gen(apiFileName),
    resolveImports(instance, program, apiFileName),
  );
  const diagnostics = [
    ...syntacticDiagnostics,
    ...emitResult.diagnostics,
    ...semanticDiagnostics,
  ];

  recordMissingImports(instance, filePath, diagnostics);

  // A synthetic program has no config files of its own - it's built from
  // the primary project's, which are what can invalidate it.
  const configFileNames = getConfigFileNames(
    (syntheticProgramId ? getPrimaryProgram(instance, snapshot) : undefined) ??
      program,
  );
  instance.configFileNames = configFileNames;
  registerTypeScriptDependencies(
    loaderContext,
    program,
    apiFileName,
    resolvedModules,
    // Keys the per-project cache - see getProjectFiles.
    syntheticProgramId ?? instance.configFilePath,
    configFileNames,
    instance,
  );
  keepFileLayerWithModule(instance, loaderContext, filePath, {
    fileName,
    resourcePath: loaderContext.resourcePath,
    blockName,
    contents,
    directImports: instance.filesWithMissingImports.has(filePath)
      ? undefined
      : instance.directImportsCache.get(filePath),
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

  instance.changedFilesThisBuild.add(apiFileName);

  return {
    ...getOutputAndSourceMapFromTypeScriptEmit(emitResult),
    configParseErrorMessage: undefined,
  };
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
          diagnostic =>
            diagnostic.code !== constants.commonSourceDirectoryDiagnosticCode,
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
    forgetSeenOnDisk(typeScriptInstance.fileLayers);
    typeScriptInstance.dependencyVersionTags.clear();
    return;
  }
  const { resolvedFilePathCache, removedWatchedFiles } = typeScriptInstance;
  const modifiedFileNames = [...(modifiedFiles ?? [])];
  for (const fileName of [...modifiedFileNames, ...(removedFiles ?? [])]) {
    const filePath = resolvedFilePathCache(fileName);
    forgetSeenOnDisk(typeScriptInstance.fileLayers, filePath);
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
    fallbackFile: instance.configFilePath,
  });

  return {
    outputText: undefined,
    sourceMapText: undefined,
    configParseErrorMessage: instance.colors.red(
      'error while parsing tsconfig.json',
    ),
  };
}

type SnapshotChanges = Pick<
  CreateSnapshotParams,
  'openProjects' | 'createPrograms' | 'reconfigurePrograms' | 'ensurePrograms'
>;

export function updateSnapshot(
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
    fileLayers,
  } = typeScriptInstance;
  const { layers, pathsToHide: removedPaths } = getOwedToSnapshot(
    fileLayers,
    hideRemovedLayers,
  );
  const paramsWithLayers: CreateSnapshotParams = {
    ...params,
    fileSystem:
      layers.length === 0 && removedPaths.length === 0
        ? undefined
        : createFileSystemLayer(
            layers.map(({ fileName, contents }): [string, string] => [
              fileName,
              contents,
            ]),
            removedPaths.length === 0 ? undefined : { removedPaths },
          ),
  };
  const snapshot = previousSnapshot
    ? previousSnapshot.update(paramsWithLayers)
    : api.createSnapshot(paramsWithLayers);

  // Only now: a failed update must leave them owed.
  markSentToSnapshot(fileLayers, hideRemovedLayers);
  for (const removedPath of removedPaths) {
    typeScriptInstance.hiddenLayerPaths.add(removedPath);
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
    !haveProjectDirectoriesChanged(
      typeScriptInstance,
      getLastKnownProjectFiles(typeScriptInstance)?.fileNames,
    )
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
  for (const [, { fileName, resourcePath }] of getFileLayers(
    typeScriptInstance.fileLayers,
  )) {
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

export function openPrimaryProject(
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
  const { resolvedFilePathCache, fileLayers, virtualResourcePaths } =
    typeScriptInstance;
  const layerKey = resolvedFilePathCache(fileName);
  const resourceKey = resolvedFilePathCache(resourcePath);
  refreshChangedFileLayers(typeScriptInstance);
  const previousLayer = getFileLayer(fileLayers, layerKey);
  // A rebuild compiles again every file that imports a changed one, each
  // with the text it had before. A file that was on disk when it was last
  // looked at, and that webpack's watcher hasn't reported since, isn't
  // looked at again: a read of each took 5% or more of such a rebuild on
  // macOS and Windows.
  const unchangedOnDisk =
    previousLayer !== undefined &&
    previousLayer.contents === contents &&
    isSeenOnDisk(fileLayers, layerKey);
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
  let seenOnDisk = unchangedOnDisk;
  if (unchangedOnDisk) {
    differsFromDisk = previousLayer.differsFromDisk;
  } else {
    // Text the API holds without ever having been given it, it read from
    // disk: reading every compiled file again here would only repeat that.
    // Not only a file that has a layer now: the API keeps the layer of a
    // file that ts-loader has forgotten the layer of.
    const diskContents =
      snapshotIsCurrent && !wasEverLayered(fileLayers, layerKey)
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
    seenOnDisk =
      diskContents !== undefined && wasFile && layerKey === resourceKey;
  }
  const fileLayer: FileLayer = {
    ...compiledAs,
    fileName,
    contents,
    resourcePath,
    wasFile,
    differsFromDisk,
  };
  setFileLayer(fileLayers, layerKey, fileLayer, true, seenOnDisk);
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
  for (const [layerKey, layeredFile] of getFileLayers(
    typeScriptInstance.fileLayers,
  )) {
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
    if (hasOwnName || !fs.existsSync(layeredFile.fileName)) {
      hideFileLayer(typeScriptInstance, layerKey, layeredFile, hasOwnName);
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
export function refreshChangedFileLayers(
  typeScriptInstance: TypeScriptInstance,
) {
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
  const { fileLayers } = typeScriptInstance;
  const removedLayer = getRemovedFileLayer(fileLayers, layerKey);
  const previousLayer = getFileLayer(fileLayers, layerKey) ?? removedLayer;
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
  // Seen on disk: read since the watcher's report, so its compile needn't
  // read it again.
  setFileLayer(
    fileLayers,
    layerKey,
    fileLayer,
    removedLayer !== undefined || contents !== previousLayer.contents,
    true,
  );
  typeScriptInstance.virtualResourcePaths.delete(layerKey);
  return true;
}

function forgetFileLayer(
  typeScriptInstance: TypeScriptInstance,
  layerKey: FilePath,
  pathToHide?: string,
  keepForReturn?: boolean,
) {
  removeFileLayer(
    typeScriptInstance.fileLayers,
    layerKey,
    pathToHide,
    keepForReturn,
  );
  // Or it stays a root of the synthetic program, which is then reconfigured
  // the next time a file is compiled in it.
  forgetOrphanRoot(typeScriptInstance, layerKey);
}

/**
 * Forgets the layer and hides its name from the API, which keeps a layer
 * whatever it is told of the file, and finds it again when it next lists the
 * directory.
 */
export function hideFileLayer(
  typeScriptInstance: TypeScriptInstance,
  layerKey: FilePath,
  { fileName }: FileLayer,
  keepForReturn = false,
) {
  forgetFileLayer(
    typeScriptInstance,
    layerKey,
    path.resolve(fileName),
    keepForReturn,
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
  const { fileLayers, inputFiles } = typeScriptInstance;
  for (const [layerKey, layeredFile] of getFileLayers(fileLayers)) {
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
  const { orphanRootFileNames, fileLayers } = typeScriptInstance;
  for (const [rootKey, fileName] of orphanRootFileNames) {
    if (!hasFileLayer(fileLayers, rootKey) && !fs.existsSync(fileName)) {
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

export function getPrimaryProject(
  { configFilePath }: TypeScriptInstance,
  snapshot: Snapshot,
): Project | undefined {
  return snapshot.getConfiguredProject(configFilePath);
}

export function getPrimaryProgram(
  typeScriptInstance: TypeScriptInstance,
  snapshot: Snapshot,
): Program | undefined {
  return getPrimaryProject(typeScriptInstance, snapshot)?.program;
}

export function getOrphanProgram(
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

export function getSourceFileNames(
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

export function getConfigFileParsingDiagnostics(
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
export function getPrimaryConfigErrors(
  typeScriptInstance: TypeScriptInstance,
  primaryProgram: Program | undefined,
): readonly Diagnostic[] {
  return primaryProgram === undefined ||
    getOverriddenConfig(typeScriptInstance) !== undefined
    ? []
    : getConfigFileParsingDiagnostics(primaryProgram);
}

/** Whether the overridden config can't be used: no file is compiled then. */
export function cannotBeUsed(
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
export function getPrimaryConfig(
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
export function reclassifyLinkedLibraryFiles(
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

export function createOrphanProgram(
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
export function reconfigureOrphanProgram(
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
    instance,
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
export function hasFileNotOnDisk({
  fileLayers,
  resolvedFilePathCache,
  virtualResourcePaths,
}: TypeScriptInstance) {
  for (const [layerKey, { resourcePath }] of getFileLayers(fileLayers)) {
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
  { fileLayers, resolvedFilePathCache }: TypeScriptInstance,
  apiFileName: string,
  resourcePath: string,
): string {
  const resourceKey = resolvedFilePathCache(resourcePath);
  if (resolvedFilePathCache(apiFileName) === resourceKey) {
    return apiFileName;
  }
  const alternativeFileName = apiFileName.replace(/(\.tsx?)$/, '.ts-loader$1');
  for (const layerFileName of [alternativeFileName, apiFileName]) {
    const layeredFile = getFileLayer(
      fileLayers,
      resolvedFilePathCache(layerFileName),
    );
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
export function getVueBlockName(resourceQuery: string): string | undefined {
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
  // Added to what the module already depends on: a loader that ran before
  // this one may have read other files to make the text it handed over.
  //
  // Not `fileName`: with a suffix appended it names no file, and the module
  // would no longer be rebuilt when its own file changes.
  loaderContext.addDependency(path.normalize(loaderContext.resourcePath));

  // Their versions go into buildMeta below.
  const dependencyVersionTags: string[] = [];
  const addDependency = (dependencyFileName: string) => {
    const watchableFileName = toWatchableFileName(instance, dependencyFileName);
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
  for (const dtsFileName of getProjectFiles(instance, projectKey, program)
    .dtsFileNames) {
    if (dtsFileName !== apiFileName) {
      // API names are forward-slashed; webpack's addDependency rejects
      // non-native absolute paths on Windows.
      addDependency(path.normalize(dtsFileName));
    }
  }

  registerResolvedImportDependencies(
    instance,
    apiFileName,
    resolvedModules,
    getSourceFileNames(instance, program).filePaths,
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
export function getProjectFiles(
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
  const { dependencyVersionTags } = instance;
  const watchedFilePath = instance.resolvedFilePathCache(watchableFileName);
  let versionTag = dependencyVersionTags.get(watchedFilePath);
  if (versionTag === undefined) {
    const diskContents = getDiskContents(
      instance,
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
  const { fileLayers } = typeScriptInstance;
  const filePath = typeScriptInstance.resolvedFilePathCache(watchableFileName);
  // A compiled file that had its text on disk when it was last looked at
  // (see stageFileLayer).
  const fileLayer = getFileLayer(fileLayers, filePath);
  if (
    fileLayer !== undefined &&
    !fileLayer.differsFromDisk &&
    isSeenOnDisk(fileLayers, filePath)
  ) {
    return fileLayer.contents;
  }
  // A file TypeScript was never given the text of, it read from disk.
  if (
    !wasEverLayered(fileLayers, filePath) &&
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
  const compiledText = getFileLayer(
    instance.fileLayers,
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
export function getCachedDirectResolvedImports(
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
 * `api.batch` for any number of requests, a chunk at a time, which bounds
 * the size of each batched request and of its response. `batch` also takes
 * its requests as arguments, and Node.js can't pass much over 100,000 of
 * those.
 */
export function batchInChunks<Request extends AnyAPIRequestGenerator>(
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
  { fileLayers }: TypeScriptInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  filePath: FilePath,
  cachedFileLayer: CachedFileLayer,
) {
  const buildInfo = loaderContext._module?.buildInfo;
  if (
    buildInfo !== undefined &&
    getFileLayer(fileLayers, filePath)?.differsFromDisk
  ) {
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
export function restoreCachedFileLayers(
  instance: TSInstance,
  compilation: webpack.Compilation,
  madeUpNames: boolean,
): boolean {
  const { resolvedFilePathCache } = instance;
  if (cannotBeUsed(getOverriddenConfig(instance))) {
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
      hasFileLayer(instance.fileLayers, filePath)
    ) {
      return;
    }
    // As its compile left them: an import of a `.vue` file that a
    // declaration answered then would resolve to the restored file now.
    if (directImports !== undefined) {
      instance.directImportsCache.set(filePath, directImports);
    }
    stageFileLayer(
      instance,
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
  const snapshot = replaceSnapshot(instance, {
    ensurePrograms: true,
  });
  const primaryProject = getPrimaryProject(instance, snapshot);
  const primaryProgram = primaryProject?.program;
  const primaryConfig = getPrimaryConfig(instance, primaryProject);
  for (const { apiFileName, filePath, forceSyntheticRoot } of restoredFiles) {
    if (
      // As prepareSnapshotForFile has it.
      !isCompiledInPrimaryProgram(
        instance,
        primaryProgram,
        forceSyntheticRoot,
        program =>
          hasFileToEmit(
            instance,
            instance.configFilePath,
            program,
            apiFileName,
          ),
      )
    ) {
      // The recheck makes the synthetic program of them, or adds them to it.
      addOrphanRoot(instance, primaryConfig, apiFileName, forceSyntheticRoot);
    }
    // What the first recheck found of one was of the text on disk.
    instance.pendingDiagnostics.delete(filePath);
    // So that the recheck checks the files that import it.
    instance.changedFilesThisBuild.add(apiFileName);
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
  return parseResource(resource).path;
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
export function restoreOrphanRoots(
  instance: TSInstance,
  compilation: webpack.Compilation,
): boolean {
  const { snapshot, orphanProgram, orphanRootFileNames } = instance;
  if (snapshot === undefined || cannotBeUsed(getOverriddenConfig(instance))) {
    return false;
  }
  const primaryProject = getPrimaryProject(instance, snapshot);
  const primaryProgram = primaryProject?.program;
  const orphanProjectProgram = getOrphanProgram(instance, snapshot);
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
    const filePath = instance.resolvedFilePathCache(fileName);
    const forceSyntheticRoot = needsSyntheticRoot(
      instance.loaderOptions,
      fileName,
    );
    if (
      orphanRootFileNames.has(filePath) ||
      isCompiledInPrimaryProgram(
        instance,
        primaryProgram,
        forceSyntheticRoot,
        program =>
          hasFileToEmit(instance, instance.configFilePath, program, fileName),
      ) ||
      // In the synthetic program through a root's import, as
      // ensureOrphanProgram leaves it.
      (!forceSyntheticRoot &&
        orphanProgram !== undefined &&
        orphanProjectProgram !== undefined &&
        hasFileToEmit(
          instance,
          orphanProgram.id,
          orphanProjectProgram,
          fileName,
        ))
    ) {
      return;
    }
    primaryConfig ??= getPrimaryConfig(instance, primaryProject);
    const rootCount = orphanRootFileNames.size;
    addOrphanRoot(instance, primaryConfig, fileName, forceSyntheticRoot);
    if (orphanRootFileNames.size > rootCount) {
      restored = true;
      // So that the recheck checks the files that import it.
      instance.changedFilesThisBuild.add(fileName);
    }
  });
  return restored;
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
export function recordMissingImports(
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
 * The file webpack should watch for `fileName`. A layer's own name can be one
 * that only TypeScript knows (see toApiFacingFileName): watched, it is
 * reported as removed on the next rebuild, and TypeScript told to forget it.
 *
 * `undefined` for the name of a layer whose file has been removed, which an
 * import still resolves to until the layer is hidden (see updateSnapshot):
 * there is nothing to watch.
 */
export function toWatchableFileName(
  typeScriptInstance: TypeScriptInstance,
  fileName: string,
): string | undefined {
  const filePath = typeScriptInstance.resolvedFilePathCache(fileName);
  const { fileLayers } = typeScriptInstance;
  const layeredFile = getFileLayer(fileLayers, filePath);
  if (layeredFile !== undefined) {
    return layeredFile.resourcePath;
  }
  return isOwedHiding(fileLayers, filePath) ? undefined : fileName;
}

export function toFilePaths(
  { resolvedFilePathCache }: TypeScriptInstance,
  fileNames: Iterable<string>,
): Set<FilePath> {
  const filePaths = new Set<FilePath>();
  for (const fileName of fileNames) {
    filePaths.add(resolvedFilePathCache(fileName));
  }
  return filePaths;
}
