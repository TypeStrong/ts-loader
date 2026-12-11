import * as path from 'path';
import type * as webpack from 'webpack';
import type {
  APIRequestGenerator,
  Program,
  ResolvedModule,
} from 'typescript/sync';
import type { StringLiteralLikeNode } from 'typescript/ast';

import * as constants from './constants';
import {
  getFileLayer,
  isOwedHiding,
  isSeenOnDisk,
  wasEverLayered,
} from './fileLayers';
import {
  addConfigDependency,
  batchInChunks,
  isInNodeModules,
  readDiskFile,
  toContentVersionTag,
  toFilePaths,
  toForwardSlashPath,
} from './loaderUtils';
import { getSourceFileNames } from './programInfo';
import type {
  FilePath,
  LoaderOptions,
  ProjectFiles,
  TSInstance,
  TypeScriptInstance,
} from './types';

export function registerTypeScriptDependencies(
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
 * Whether the program has the file as an external library's though webpack
 * found it outside node_modules: a linked package's (`npm link`, a
 * workspace), which webpack names by its real path. The API skips emit for
 * an external library's file unless it is a root, and classic ts-loader
 * compiled these.
 */
export function isLinkedLibraryFile(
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
export function* resolveImports(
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
