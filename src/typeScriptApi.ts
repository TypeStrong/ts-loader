import * as fs from 'fs';
import * as path from 'path';
import type * as webpack from 'webpack';
import type {
  CreateSnapshotParams,
  Diagnostic,
  EmitOutput,
  ParsedCommandLine,
  Program,
  Project,
  Snapshot,
  SyntheticProjectId,
} from 'typescript/sync';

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
  isSeenOnDisk,
  markSentToSnapshot,
  removeFileLayer,
  setFileLayer,
  wasEverLayered,
} from './fileLayers';
import { getCustomModuleResolver } from './customModuleResolver';
import { buildTypeScriptErrors } from './diagnostics';
import type {
  CachedFileLayer,
  FileLayer,
  InputFiles,
  LoaderOptions,
  ProjectFiles,
  SyntheticProgram,
  TypeScriptEmit,
  TypeScriptInstance,
  TypeScriptProcessState,
  TSInstance,
  ResolvedFilePathCache,
  FilePath,
} from './types';
import {
  batchInChunks,
  getOrCreate,
  isInNodeModules,
  readDiskFile,
  toFilePaths,
} from './loaderUtils';
import {
  getProjectFiles,
  isLinkedLibraryFile,
  registerTypeScriptDependencies,
  resolveImports,
} from './moduleDependencies';
import {
  haveProjectDirectoriesChanged,
  isInDirectory,
} from './projectDirectories';
import {
  failWithConfigErrors,
  getConfigOverrides,
  getOverriddenConfig,
  parseProjectConfig,
} from './projectConfig';
import {
  getConfigFileNames,
  getConfigFileParsingDiagnostics,
} from './programInfo';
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
    customResolveModuleName: loaderOptions.resolveModuleName,
    useCaseSensitiveFileNames,
    outputPath,
    inputFiles,
    orphanRootFileNames: new Map(),
    removedWatchedFiles: new Set(),
    virtualResourcePaths: new Set(),
    changedFilesThisBuild: new Set(),
  };
}

function createProcessState(
  compilerPackage: string,
  useCaseSensitiveFileNames: boolean,
): TypeScriptProcessState {
  const typeScriptApiModule = loadTypeScriptApiModule(compilerPackage);
  // Passed explicitly so the API agrees with `resolvedFilePathCache`.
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
    resolveModuleNameErrors: new Map(),
    resolveModuleNameCache: new Map(),
    customModuleResolver: undefined,
  };
}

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
 * webpack 4 never says which files were removed, and nothing the API offers
 * makes it see that a layered file has gone and still notice if it returns.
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

/** `close()` throws once the process is gone. */
function closeTypeScriptApi({ api }: TypeScriptInstance): boolean {
  try {
    api.close();
    return true;
  } catch {
    return false;
  }
}

export function closeTypeScriptApiWithCompiler(
  typeScriptInstance: TypeScriptInstance,
): boolean {
  typeScriptInstance.closedWithCompiler = true;
  return closeTypeScriptApi(typeScriptInstance);
}

/**
 * webpack lets a closed compiler build again, and a plugin can run a child
 * compiler more than once. Nothing watched the files in between.
 */
export function reopenTypeScriptApiClosedWithCompiler(instance: TSInstance) {
  if (instance.closedWithCompiler) {
    replaceTypeScriptApi(instance, true);
  }
}

function replaceTypeScriptApi(instance: TSInstance, afterDeath: boolean) {
  closeTypeScriptApi(instance);
  // A dead process may be why a removal was never passed on.
  forgetRemovedFileLayers(instance, instance.pendingRemovedFiles);
  // Roots that are gone would be errors in the synthetic program.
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
  // `apiFileName` for API calls; `fileName` for webpack and the user.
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

  // Not the API's nearest-tsconfig auto-discovery, which can pick an
  // unrelated tsconfig.json closer to `fileName` on disk.
  const configuredProject = syntheticProgramId
    ? snapshot.getProject(syntheticProgramId)
    : getPrimaryProject(instance, snapshot);
  // A configured project that failed to parse must surface, not fall back.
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

  // A synthetic program has no config files of its own.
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

  // Under TypeScript's name for the file, which the end-of-build recheck
  // knows: under webpack's it reported the errors a second time.
  instance.pendingDiagnostics.set(filePath, {
    fileName,
    resource: loaderContext.resource,
    errors: buildTypeScriptErrors(
      instance,
      diagnostics,
      // webpack's own, as the end-of-build recheck and classic ts-loader use.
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

/** With neither set, webpack doesn't say what changed: everything may have. */
export function recordChangesSinceLastBuild(
  typeScriptInstance: TypeScriptInstance,
  modifiedFiles: ReadonlySet<string> | undefined,
  removedFiles: ReadonlySet<string> | undefined,
) {
  typeScriptInstance.overriddenConfig = undefined;
  typeScriptInstance.resolveModuleNameCache.clear();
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
  // Merged, not replaced: a rebuild that compiles nothing through ts-loader
  // never reaches updateSnapshot. A file's latest change wins.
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

/** The watcher looks at the disk, so it reports a virtual module as removed. */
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

type SnapshotChanges = Pick<
  CreateSnapshotParams,
  'openProjects' | 'createPrograms' | 'reconfigurePrograms' | 'ensurePrograms'
>;

export function updateSnapshot(
  typeScriptInstance: TypeScriptInstance,
  fileName: string,
  changes?: SnapshotChanges,
  // Only from the end-of-build recheck: files compiled this build.
  changedFileNames?: ReadonlySet<string>,
) {
  const {
    pendingInvalidation,
    pendingChangedFiles: changedFiles,
    pendingRemovedFiles: removedFiles,
    directImportsCache,
  } = typeScriptInstance;
  const toApiFacingFileNames =
    changedFiles || removedFiles
      ? makeApiFacingFileNamesLookup(typeScriptInstance)
      : undefined;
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
            // webpack's watcher doesn't report the config files, and
            // `configFileNames` is unset until the config parses.
            // So the root config is named too.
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
  // A created file can satisfy imports that previously failed to resolve.
  // Otherwise only the listed files' own entries can be stale.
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
    // A rescan leaves a removed file among those `include` matched, reported
    // as TS6053 on every build after. So removals go in an update of their own.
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
    // Hidden in the update that tells the API of the removals, a file that
    // `include` matched was reported as not found (TS6053) for one build.
    removedFiles === undefined || removedFiles.size === 0,
  );
}

/**
 * The API keeps no "latest snapshot" of its own, so each one must be built
 * via `update` on the previous to keep its cache
 * (https://github.com/microsoft/TypeScript/pull/64204).
 */
export function replaceSnapshot(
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

/** webpack's watcher reports created and restored files as modified. */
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
 * Nothing watches a file that webpack doesn't bundle until it's in the
 * program, and the API doesn't look for new files by itself.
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
      // A missing `files` entry would otherwise force the rescan every rebuild.
      fs.existsSync(fileName),
  );
}

/** The orphan program contains the whole primary project too. */
function getLastKnownProjectFiles(
  typeScriptInstance: TypeScriptInstance,
): ProjectFiles | undefined {
  return typeScriptInstance.projectFilesCache.get(
    typeScriptInstance.resolvedFilePathCache(
      typeScriptInstance.orphanProgram?.id ?? typeScriptInstance.configFilePath,
    ),
  );
}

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
 * A made-up name only counts while a layer has it: a real file can have that
 * name too (see avoidRealFileName), and would be reported in its place.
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
 * `contents` can differ from disk (another loader ran first) or not exist
 * there. The primary project is refreshed only on the first call of a build:
 * https://github.com/microsoft/TypeScript/issues/63875#issuecomment-5513828692
 * A snapshot update costs time that grows with the project, so a file the
 * API has already read the same text of from disk isn't sent at once.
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
  snapshotIsCurrent: boolean;
}

export function stageFileLayer(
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
  // A rebuild recompiles every importer of a changed file with unchanged text:
  // reading each took 5% or more of such a rebuild on macOS and Windows.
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
    // Text the API holds without having been given it, it read from disk. The
    // API keeps the layer of a file that ts-loader has forgotten the layer of.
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
    // A change to a file of a name ts-loader made up is never reported.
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
 * A layer outlives its file. `removedFileNames` are webpack's names: a
 * layer's own may carry a suffix, and one file can have several layers.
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
    // A made-up name only comes back by being compiled; a file's own name is
    // kept for refreshChangedFileLayers. A made-up name that a real file has
    // too can't be hidden, or the API would miss that file.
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
 * a removed one, whose layer is hidden, would stay hidden when put back.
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

/** Only for a layer of the file's own name: a made-up name is in no file. */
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
  // Seen on disk: its compile needn't read it again.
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
  // Or it stays a root of the synthetic program.
  forgetOrphanRoot(typeScriptInstance, layerKey);
}

/** The API keeps a layer and finds it again when next listing the directory. */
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

function forgetMissingFileLayers(typeScriptInstance: TypeScriptInstance) {
  const { fileLayers, inputFiles } = typeScriptInstance;
  for (const [layerKey, layeredFile] of getFileLayers(fileLayers)) {
    if (isMissing(inputFiles, layeredFile)) {
      forgetFileLayer(typeScriptInstance, layerKey);
    }
  }
  forgetMissingOrphanRoots(typeScriptInstance);
}

/** A root carried over from the replaced process has no layer: it's on disk. */
function forgetMissingOrphanRoots(typeScriptInstance: TypeScriptInstance) {
  const { orphanRootFileNames, fileLayers } = typeScriptInstance;
  for (const [rootKey, fileName] of orphanRootFileNames) {
    if (!hasFileLayer(fileLayers, rootKey) && !fs.existsSync(fileName)) {
      forgetOrphanRoot(typeScriptInstance, rootKey);
    }
  }
}

/** A virtual resource, or a file webpack can't tell about, counts as there. */
function isMissing({ isFileNow }: InputFiles, layeredFile: FileLayer) {
  return layeredFile.wasFile && isFileNow(layeredFile.resourcePath) === false;
}

/** Every program holding the file has to agree: a program can lag behind. */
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

export function isCompiledInPrimaryProgram(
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

/** None with config overrides: the primary program's config isn't used then. */
export function getPrimaryConfigErrors(
  typeScriptInstance: TypeScriptInstance,
  primaryProgram: Program | undefined,
): readonly Diagnostic[] {
  return primaryProgram === undefined ||
    getOverriddenConfig(typeScriptInstance) !== undefined
    ? []
    : getConfigFileParsingDiagnostics(primaryProgram);
}

export function cannotBeUsed(
  overriddenConfig: ParsedCommandLine | undefined,
): overriddenConfig is ParsedCommandLine {
  return overriddenConfig !== undefined && overriddenConfig.errors.length > 0;
}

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
  // Layered first: a layered file can change what `include` globs match.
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
 * One synthetic program for every "orphan" file the primary project doesn't
 * include, like classic ts-loader's single program. A superset of the primary
 * project, so also the full import graph for recheckAllTransitiveDependants.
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
      // A root dropped when the file was deleted is added again below.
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
 * A linked package's file that has become a root is no external library's
 * file any more, nor are its relative imports; getProjectFiles can't tell.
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

/** With config overrides the config's own roots arrive here too. */
export function addOrphanRoot(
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
 * grows with the square of the project, so the result is kept.
 */
function getOrphanProgramParams(
  typeScriptInstance: TypeScriptInstance,
  primaryConfig: ParsedCommandLine,
): NonNullable<TypeScriptInstance['orphanProgramParams']> {
  let cached = typeScriptInstance.orphanProgramParams;
  if (cached?.primaryConfig !== primaryConfig) {
    const moduleResolver = getCustomModuleResolver(
      typeScriptInstance,
      primaryConfig.options,
    );
    const params = {
      rootFiles: [
        ...new Set([
          ...primaryConfig.fileNames,
          ...typeScriptInstance.orphanRootFileNames.values(),
        ]),
      ].sort(),
      compilerOptions: primaryConfig.options,
      options: {
        projectReferences: primaryConfig.projectReferences,
        moduleResolver,
      },
    };
    cached = {
      primaryConfig,
      params,
      // A `ModuleResolver` holds the API client, so its id stands in for it.
      configuration: JSON.stringify({
        ...params,
        options: { ...params.options, moduleResolver: moduleResolver?.id },
      }),
    };
    typeScriptInstance.orphanProgramParams = cached;
  }
  return cached;
}

export interface ModuleFile {
  apiFileName: string;
  filePath: FilePath;
  /** OS-native. */
  resourcePath: string;
  compiledAs: CompiledAs;
  forceSyntheticRoot: boolean;
}

/** The same for a compiled file and one restored from webpack's cache. */
export function getModuleFile(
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
 * `allowTsInNodeModules` opts in via the synthetic program.
 */
export function needsSyntheticRoot(
  loaderOptions: LoaderOptions,
  fileName: string,
): boolean {
  return loaderOptions.allowTsInNodeModules && isInNodeModules(fileName);
}

/**
 * The API rejects a file whose extension it doesn't know (e.g. a Vue SFC's
 * `<script>` block) and offers no way to set its ScriptKind. `.ts` is
 * appended, so relative imports still resolve from its directory.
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
 * (`schema.graphql.ts` beside `schema.graphql`); to TypeScript the two would
 * be one file. Only looked for when the file is first layered: a real file
 * that takes the name later is not noticed.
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
 * vue-loader sends each block of a `.vue` file as a request for that same
 * file (`App.vue?vue&type=template&ts=true`). Under one name, the block
 * compiled last would be what an import resolves to, and a template has no
 * default export.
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

/** Kept in webpack's persistent cache if TypeScript can't read it from disk. */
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

/** "Cannot find module"; TS2882 for an import of nothing but side effects. */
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
