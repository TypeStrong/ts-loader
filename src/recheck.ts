import * as fs from 'fs';
import * as path from 'path';
import type * as webpack from 'webpack';
import type { Diagnostic, Program, Snapshot } from 'typescript/sync';

import * as constants from './constants';
import {
  getFileLayer,
  getFileLayers,
  getRemovedFileLayers,
  hasFileLayer,
  hasNamesOwedHiding,
} from './fileLayers';
import {
  buildTypeScriptErrors,
  getErrorModule,
  getPendingModuleKey,
  hasModuleErrorNaming,
  isRestoredModuleOfInstance,
  removeTSLoaderErrorsOfModules,
} from './diagnostics';
import type { ModulesByFile } from './diagnostics';
import { restoreCachedFileLayers, restoreOrphanRoots } from './cacheRestore';
import type {
  FileLayer,
  PendingTypeScriptDiagnostics,
  TypeScriptInstance,
  TSInstance,
  FilePath,
} from './types';
import {
  batchInChunks,
  getOrCreate,
  parseResource,
  toFilePaths,
  wasModuleBuilt,
} from './loaderUtils';
import {
  getCachedDirectResolvedImports,
  getProjectFiles,
  toWatchableFileName,
} from './moduleDependencies';
import { getOverriddenConfig, parseProjectConfig } from './projectConfig';
import {
  getConfigFileParsingDiagnostics,
  getSourceFileNames,
} from './programInfo';
import {
  cannotBeUsed,
  createOrphanProgram,
  getOrphanProgram,
  getPrimaryConfig,
  getPrimaryConfigErrors,
  getPrimaryProgram,
  getPrimaryProject,
  getVueBlockName,
  hasFileNotOnDisk,
  hideFileLayer,
  openPrimaryProject,
  reclassifyLinkedLibraryFiles,
  reconfigureOrphanProgram,
  recordMissingImports,
  refreshChangedFileLayers,
  restartTypeScriptApiIfLayeredFileIsGone,
  updateSnapshot,
} from './typeScriptApi';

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
  // Nothing else has webpack report a removed file that is put back, when
  // no module imports it.
  for (const removedLayer of getRemovedFileLayers(instance.fileLayers)) {
    compilation.missingDependencies.add(removedLayer.resourcePath);
  }
  for (const removedFileName of instance.removedWatchedFiles) {
    compilation.missingDependencies.add(removedFileName);
  }
  const changedFileNames = instance.changedFilesThisBuild;
  const watcherChangedFiles = instance.watcherChangedFiles;
  const hadSnapshot = instance.snapshot !== undefined;
  if (
    (!hadSnapshot && !instance.recheckWithoutSnapshot) ||
    (changedFileNames.size === 0 && watcherChangedFiles?.size === 0)
  ) {
    return undefined;
  }
  const anchorFileName = findRecheckAnchor(
    instance,
    changedFileNames,
    hadSnapshot,
  );
  if (anchorFileName === undefined) {
    // What changed stays owed to a build that has a file to check.
    return undefined;
  }
  // Consumed up front so a later throw here can't replay the same recheck
  // (with a now-stale program) on the next build.
  instance.changedFilesThisBuild = new Set();
  instance.watcherChangedFiles = new Set();
  const { recheckEverything } = instance;
  instance.recheckEverything = false;

  const programs = refreshRecheckPrograms(
    instance,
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
  if (getPrimaryConfigErrors(instance, programs.primaryProgram).length > 0) {
    // Each file compiled fails on a config that can't be used (see
    // failWithConfigErrors), and errors stored for a file here would take
    // the config's off its module. The files are found all the same, to be
    // watched, and checked once the config can be used.
    instance.recheckEverything = true;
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
  const { fileLayers } = instance;
  for (const [filePath, pending] of instance.pendingDiagnostics) {
    // A `keepsStoredErrors` file's are all there is to go by.
    if (
      pending.errors.length > 0 &&
      !getFileLayer(fileLayers, filePath)?.keepsStoredErrors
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
  const { orphanRootFileNames, fileLayers, resolvedFilePathCache } =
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
            (hasFileLayer(fileLayers, filePath) || fs.existsSync(fileName))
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
  if (primaryProject && hasNamesOwedHiding(typeScriptInstance.fileLayers)) {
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
  const { resolvedFilePathCache } = instance;
  // A file compiled before its import's layer was hidden was checked with
  // the layer still there.
  const hiddenLayerPaths = [...instance.hiddenLayerPaths];
  instance.hiddenLayerPaths.clear();
  const watcherChangedFilePaths =
    watcherChangedFiles && toFilePaths(instance, watcherChangedFiles);

  forgetImportsNewFilesMaySatisfy(instance);
  const changed = [
    ...changedFileNames,
    ...(watcherChangedFilePaths ?? []),
    ...hiddenLayerPaths,
  ];
  const findDependants = (fileNames: readonly string[]) =>
    findTransitiveDependants(
      instance,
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
    if (getFileLayer(instance.fileLayers, changedFilePath)?.keepsStoredErrors) {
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
  const recheckFilesWithErrors = !hasFileNotOnDisk(instance);
  for (const projectFileName of projectFileNames) {
    const projectFilePath = resolvedFilePathCache(projectFileName);
    const pending = instance.pendingDiagnostics.get(projectFilePath);
    const neverChecked = pending === undefined;
    const keepsStoredErrors = getFileLayer(
      instance.fileLayers,
      projectFilePath,
    )?.keepsStoredErrors;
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
        instance,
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
  const { all, api } = instance;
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
    recordMissingImports(instance, filePath, diagnostics);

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
  const layeredFile = getFileLayer(instance.fileLayers, filePath);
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
  const { fileLayers, resolvedFilePathCache } = instance;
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
  const changedFilePaths = toFilePaths(instance, changedFileNames);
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
      getFileLayer(fileLayers, projectFilePath)?.blockName === undefined &&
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
  const blockLayers: [FilePath, FileLayer][] = [];
  for (const layer of getFileLayers(instance.fileLayers)) {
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
    const { path: resourcePath, query } = parseResource(resource);
    if (query === '') {
      if (wasModuleBuilt(compilation, module)) {
        builtFiles.add(instance.resolvedFilePathCache(resourcePath));
      }
      return;
    }
    const blockName = getVueBlockName(query);
    if (blockName !== undefined) {
      requestedBlocks.add(toBlockKey(resourcePath, blockName));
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
    hideFileLayer(instance, layerKey, blockLayer);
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
 * Errors about where `tsc` would write its output (TS5011, TS5055, TS5056,
 * TS6059). ts-loader hands its output to webpack instead, and classic
 * didn't report them when type checking. (transpileOnly does report them,
 * all but TS5011.)
 */
const emitLayoutDiagnosticCodes = [
  constants.commonSourceDirectoryDiagnosticCode,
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
  const { snapshot, configFilePath } = instance;
  const { transpileOnly } = instance.loaderOptions;
  // What the errors are read from; they only change when it does.
  const source = transpileOnly ? instance.transpileConfig : snapshot;
  if (source === undefined) {
    return;
  }

  if (instance.programErrorsSource !== source) {
    instance.programErrors = buildTypeScriptErrors(
      instance,
      transpileOnly
        ? (instance.transpileConfigDiagnostics ?? [])
        : getTypeCheckProgramDiagnostics(snapshot!, instance),
      compilation.compiler.context,
      undefined,
      { fallbackFile: configFilePath },
    );
    instance.programErrorsSource = source;
  }

  // Set every build: forgetGoneFiles drops entries for files that are
  // neither a module nor a source file.
  const key = instance.resolvedFilePathCache(configFilePath);
  const errors = [
    ...(instance.programErrors ?? []),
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
  const { configFilePath } = instance;
  const diagnostics = getPrimaryConfigErrors(
    instance,
    getPrimaryProgram(instance, snapshot),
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
    instance.api,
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
