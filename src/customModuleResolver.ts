import * as path from 'path';
import type * as webpack from 'webpack';
import type {
  CompilerOptions,
  ModuleResolver,
  Program,
  StaticModuleResolution,
} from 'typescript/sync';
import type { StringLiteralLikeNode } from 'typescript/ast';

import { batchInChunks, getOrCreate } from './loaderUtils';
import { getSourceFileNames } from './programInfo';
import type { FilePath, TypeScriptInstance } from './types';

/**
 * Adapts the `resolveModuleName` loader option to the API's resolver
 * callback. Only synthetic programs accept a resolver, so with this option
 * set every file compiles in the orphan program (see getConfigOverrides).
 * Recreated when compiler options change, since the default resolution
 * behind `resolveDefault` depends on them.
 */
export function getCustomModuleResolver(
  typeScriptInstance: TypeScriptInstance,
  compilerOptions: CompilerOptions,
): ModuleResolver | undefined {
  const { customResolveModuleName } = typeScriptInstance;
  if (!customResolveModuleName) {
    return undefined;
  }
  const configuration = JSON.stringify(compilerOptions);
  if (
    typeScriptInstance.customModuleResolver?.configuration === configuration
  ) {
    return typeScriptInstance.customModuleResolver.resolver;
  }

  // A resolver replaced here may still back the current snapshot's program,
  // so it isn't disposed; api.close() releases it.
  typeScriptInstance.resolveModuleNameCache.clear();
  const { api, resolveModuleNameCache, resolveModuleNameErrors } =
    typeScriptInstance;
  const defaultResolver = api.createModuleResolver(compilerOptions);
  const resolver = api.createModuleResolver(compilerOptions, {
    resolveModuleName(
      moduleName,
      containingDirectory,
      resolutionMode,
      options,
    ) {
      // The API asks once per import, not once per name and directory.
      const request = `${resolutionMode}\0${moduleName}\0${containingDirectory}`;
      if (resolveModuleNameCache.has(request)) {
        return resolveModuleNameCache.get(request);
      }
      const resolveDefault = (
        defaultModuleName = moduleName,
        defaultContainingDirectory = containingDirectory,
      ) =>
        defaultResolver.resolveModuleName(
          defaultModuleName,
          defaultContainingDirectory,
          resolutionMode,
          { snapshot: options.snapshot },
        ).resolvedModule;
      // An error thrown out of the callback takes the compiler process
      // with it, so it's caught and reported at the end of the build.
      let resolvedModule: StaticModuleResolution | undefined;
      try {
        const result: unknown = customResolveModuleName(
          moduleName,
          containingDirectory,
          { resolutionMode, compilerOptions, resolveDefault },
        );
        const problem = describeInvalidResolution(result);
        if (problem === undefined) {
          resolvedModule = result as StaticModuleResolution | undefined;
          resolveModuleNameErrors.delete(request);
        } else {
          resolveModuleNameErrors.set(request, {
            moduleName,
            containingDirectory,
            message: `resolving '${moduleName}', the 'resolveModuleName' option returned ${problem}`,
          });
        }
      } catch (error) {
        resolveModuleNameErrors.set(request, {
          moduleName,
          containingDirectory,
          message: `resolving '${moduleName}', the 'resolveModuleName' option threw: ${
            error instanceof Error ? error.message : String(error)
          }${
            // What a ts-loader 9 function does when it calls `parentResolver`.
            error instanceof TypeError ? `. ${resolveModuleNameSignature}` : ''
          }`,
        });
      }
      // From the API's callback, nothing means "unresolved", whatever the
      // resolver's `moduleResolutions.fallback`.
      resolvedModule ??= resolveDefault();
      const resolution = resolvedModule && {
        resolvedFileName: resolvedModule.resolvedFileName,
        originalPath: resolvedModule.originalPath,
        packageId: resolvedModule.packageId,
      };
      resolveModuleNameCache.set(request, resolution);
      return resolution;
    },
  });
  typeScriptInstance.customModuleResolver = { resolver, configuration };
  return resolver;
}

const resolveModuleNameSignature =
  "In ts-loader 10 it is called with (moduleName, containingDirectory, context) and returns { resolvedFileName } or undefined; ts-loader 9's signature is no longer supported. See https://github.com/TypeStrong/ts-loader#resolvemodulename";

/** `undefined` for a result the `resolveModuleName` option may return. */
function describeInvalidResolution(result: unknown): string | undefined {
  if (result === undefined || result === null) {
    return undefined;
  }
  if (typeof result !== 'object') {
    return `a ${typeof result}, not an object with a 'resolvedFileName'`;
  }
  if ('resolvedModule' in result) {
    return `an object with a 'resolvedModule', as ts-loader 9 expected. ${resolveModuleNameSignature}`;
  }
  return typeof (result as { resolvedFileName?: unknown }).resolvedFileName ===
    'string'
    ? undefined
    : "an object with no 'resolvedFileName' string";
}

/**
 * Reports what went wrong in the `resolveModuleName` option. The API caches
 * resolutions, so a rebuild may not ask again and an entry can't simply be
 * dropped each build; it stays for as long as a file in its directory still
 * has the import.
 */
export function recordResolveModuleNameErrors(
  typeScriptInstance: TypeScriptInstance,
  compilation: webpack.Compilation,
) {
  const {
    resolveModuleNameErrors,
    resolvedFilePathCache,
    orphanProgram,
    snapshot,
  } = typeScriptInstance;
  if (resolveModuleNameErrors.size === 0) {
    return;
  }
  const program =
    orphanProgram && snapshot?.getProject(orphanProgram.id)?.program;
  if (program) {
    const importsByDirectory = getImportedNamesByDirectory(
      typeScriptInstance,
      program,
      new Set(
        [...resolveModuleNameErrors.values()].map(error =>
          resolvedFilePathCache(error.containingDirectory),
        ),
      ),
    );
    for (const [request, error] of resolveModuleNameErrors) {
      if (
        !importsByDirectory
          .get(resolvedFilePathCache(error.containingDirectory))
          ?.has(error.moduleName)
      ) {
        resolveModuleNameErrors.delete(request);
      }
    }
  }
  for (const message of new Set(
    [...resolveModuleNameErrors.values()].map(error => error.message),
  )) {
    compilation.errors.push(
      new Error(`ts-loader: ${message}`) as webpack.WebpackError,
    );
  }
}

/** The module names imported by the program's files in each of `directories`. */
function getImportedNamesByDirectory(
  typeScriptInstance: TypeScriptInstance,
  program: Program,
  directories: ReadonlySet<FilePath>,
): Map<FilePath, Set<string>> {
  const { api, resolvedFilePathCache } = typeScriptInstance;
  const getDirectory = (fileName: string) =>
    resolvedFilePathCache(path.dirname(fileName));
  const fileNames = getSourceFileNames(
    typeScriptInstance,
    program,
  ).fileNames.filter(fileName => directories.has(getDirectory(fileName)));
  const sourceFiles = batchInChunks(
    api,
    fileNames.map(fileName => program.getSourceFile.gen(fileName)),
  );
  const importsByDirectory = new Map<FilePath, Set<string>>();
  sourceFiles.forEach((sourceFile, index) => {
    const names = getOrCreate(
      importsByDirectory,
      getDirectory(fileNames[index]),
      () => new Set<string>(),
    );
    for (const specifierNode of sourceFile?.imports ?? []) {
      names.add((specifierNode as StringLiteralLikeNode).text);
    }
  });
  return importsByDirectory;
}
