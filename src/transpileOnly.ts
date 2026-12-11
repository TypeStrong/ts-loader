import * as path from 'path';
import type * as webpack from 'webpack';
import type { CompilerOptions, Diagnostic } from 'typescript/sync';

import { commonSourceDirectoryDiagnosticCode } from './constants';
import { reportLoaderErrors } from './diagnostics';
import { toAssetPath, toForwardSlashPath } from './loaderUtils';
import { isInDirectory } from './projectDirectories';
import type { TypeScriptEmit } from './typeScriptApi';
import type { LoaderOptions, TSInstance } from './types';

interface FileToTranspile {
  fileName: string;
  /** See toApiFacingFileName. */
  apiFileName: string;
  /** Whether it is a block of a file, as a Vue SFC's `<script>` is. */
  isBlock: boolean;
  contents: string;
  /** The project's, parsed without errors - see getTranspileConfig. */
  compilerOptions: CompilerOptions;
}

/**
 * Program-less single-file transforms, which need only the project's
 * compiler options.
 */
export function getTranspileOnlyEmit(
  instance: TSInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  {
    fileName,
    apiFileName,
    isBlock,
    contents,
    compilerOptions,
  }: FileToTranspile,
): TypeScriptEmit {
  const transpileOptions = {
    compilerOptions,
    // Used verbatim in the transpile calls' own virtual filesystem; an
    // OS-native path panics there on Windows ("mixed posix and windows paths").
    fileName: toForwardSlashPath(apiFileName),
    reportDiagnostics: true,
  };
  const { outputText, sourceMapText, diagnostics } =
    instance.api.transpileModule(contents, transpileOptions);

  reportTranspileDiagnostics(instance, loaderContext, fileName, diagnostics);

  // A block is a part of a file whose script has the declarations, and
  // would be emitted to the same path as them.
  if (
    !isBlock &&
    (compilerOptions.declaration || compilerOptions.composite) &&
    compilerOptions.isolatedDeclarations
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
  const configDiagnostics = instance.transpileConfigDiagnostics ?? [];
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
    instance.api.transpileDeclaration(contents, transpileOptions);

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
