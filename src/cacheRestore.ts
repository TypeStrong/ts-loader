import * as path from 'path';
import type * as webpack from 'webpack';
import type { ParsedCommandLine, Program } from 'typescript/sync';

import { hasFileLayer } from './fileLayers';
import { isModuleOfInstance } from './diagnostics';
import type { CachedFileLayer, TypeScriptInstance, TSInstance } from './types';
import { parseResource, wasModuleBuilt } from './loaderUtils';
import { isLinkedLibraryFile } from './moduleDependencies';
import { getOverriddenConfig } from './projectConfig';
import { getSourceFileNames } from './programInfo';
import {
  addOrphanRoot,
  cannotBeUsed,
  getModuleFile,
  getOrphanProgram,
  getPrimaryConfig,
  getPrimaryProject,
  isCompiledInPrimaryProgram,
  needsSyntheticRoot,
  replaceSnapshot,
  stageFileLayer,
} from './typeScriptApi';
import type { ModuleFile } from './typeScriptApi';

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
