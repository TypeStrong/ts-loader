import * as path from 'path';
import type * as webpack from 'webpack';
import type { ParsedCommandLine, Program } from 'typescript/sync';

import { hasFileLayer } from './fileLayers';
import { forEachModule, isModuleOfInstance } from './diagnostics';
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
 * from its persistent cache without running the loaders.
 *
 * In two steps, by `madeUpNames`. A file that is on disk under its own name
 * is checked in every new process. The first recheck had the text on disk
 * for it, so it is checked again with its own. A file of a name ts-loader
 * made up (a Vue block, an added suffix) is restored after those, and is
 * checked only if what changed in this build reaches it. Otherwise it has
 * the errors of the build that compiled it stored with its module.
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
  forEachModule(compilation, module => {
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
      addOrphanRoot(instance, primaryConfig, apiFileName, forceSyntheticRoot);
    }
    // What the first recheck found of one was of the text on disk.
    instance.pendingDiagnostics.delete(filePath);
    // So that the recheck checks the files that import it.
    instance.changedFilesThisBuild.add(apiFileName);
  }
  return true;
}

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
 * whose modules webpack took from its persistent cache without running the
 * loaders. It is a file's compile that makes it a root, and a new process
 * compiles none of these.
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
      // In the synthetic program through a root's import.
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
      instance.changedFilesThisBuild.add(fileName);
    }
  });
  return restored;
}
