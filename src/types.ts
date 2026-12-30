import type { Colors } from './colors';
import type { Asset } from './loaderUtils';
import type {
  all,
  API,
  CompilerOptions,
  Diagnostic,
  flattenDiagnosticMessage,
  ModuleResolver,
  ParsedCommandLine,
  ResolutionMode,
  ResolvedModule,
  Snapshot,
  sortAndDeduplicateDiagnostics,
  StaticModuleResolution,
  SyntheticProjectId,
} from 'typescript/sync';
import type { createFileSystemLayer } from 'typescript/fs';
import type * as webpack from 'webpack';

export interface ErrorInfo {
  code: number;
  severity: Severity;
  content: string;
  file: string;
  line: number;
  character: number;
  context: string;
}

export interface FileLocation {
  line: number;
  character: number;
}

/**
 * A canonical map key from `resolvedFilePathCache`: resolved, and lowercased
 * on case-insensitive filesystems. The form to compare the API's and
 * webpack's names in: they can differ in slashes and case on Windows. Not for
 * passing to the API.
 */
export type FilePath = string & { __filePathBrandedType: unknown };

export type Severity = 'error' | 'warning';

export const LogLevel = {
  INFO: 1,
  WARN: 2,
  ERROR: 3,
} as const;

export interface LoaderOptions {
  silent: boolean;
  logLevel: keyof typeof LogLevel;
  logInfoToStdOut: boolean;
  instance: string;
  compiler: string;
  configFile: string;
  context?: string;
  compilerOptions?: Record<string, unknown>;
  transpileOnly: boolean;
  ignoreDiagnostics: number[];
  reportFiles: string[];
  errorFormatter?: (message: ErrorInfo, colors: Colors) => string;
  colors: boolean;
  appendTsSuffixTo: (RegExp | string)[];
  appendTsxSuffixTo: (RegExp | string)[];
  allowTsInNodeModules: boolean;
  projectReferences?: boolean;
  resolveModuleName?: CustomResolveModuleName;
  useCaseSensitiveFileNames?: boolean;
}

export interface ResolveModuleNameContext {
  /** Whether the import is resolved as ESM or CommonJS, where that matters. */
  resolutionMode: ResolutionMode | undefined;
  compilerOptions: CompilerOptions;
  /**
   * TypeScript's own resolution; `moduleName` and `containingDirectory`
   * default to the ones being resolved.
   */
  resolveDefault(
    moduleName?: string,
    containingDirectory?: string,
  ): ResolvedModule | undefined;
}

/**
 * Not classic ts-loader's signature: the API says which directory an import
 * is in, not which file, and has no compiler host. Returning `undefined`
 * leaves the module to TypeScript's own resolution.
 */
interface CustomResolveModuleName {
  (
    moduleName: string,
    containingDirectory: string,
    context: ResolveModuleNameContext,
  ): StaticModuleResolution | undefined;
}

export interface SyntheticProgram {
  id: SyntheticProjectId;
  /** The root files/options it was last configured with, serialized. */
  configuration: string;
}

export interface SourceFileNames {
  fileNames: readonly string[];
  filePaths: ReadonlySet<FilePath>;
}

export interface ProjectFiles {
  /** The program's file list this was worked out from. */
  sourceFileNames: SourceFileNames;
  /** Without default-lib and external-library files. */
  fileNames: readonly string[];
  dtsFileNames: readonly string[];
  /** The external-library files outside node_modules. */
  linkedLibraryFilePaths: ReadonlySet<FilePath>;
}

interface OrphanProgramParams {
  rootFiles: string[];
  compilerOptions: ParsedCommandLine['options'];
  options: {
    projectReferences: ParsedCommandLine['projectReferences'];
    moduleResolver: ModuleResolver | undefined;
  };
}

export interface ConfigOverrides {
  compilerOptions: Record<string, unknown>;
  context?: string;
}

interface ProjectDirectories {
  /** The file list the check was last set up for. */
  fileNames: readonly string[];
  /** `undefined` where the directories can't be watched. */
  modifiedTimes: Map<string, number> | undefined;
  /** webpack's output directory, when it's left out of the walk. */
  skippedDirectory: string | undefined;
  /** A walk has failed; kept for the life of the instance. */
  unwatchable: boolean;
}

export type CreateFileSystemLayer = typeof createFileSystemLayer;

/** webpack's input file system, which can hold files that aren't on disk. */
export interface InputFiles {
  /** `undefined` if asking failed with an error code that isn't "no such file". */
  isFile: (fileName: string) => boolean | undefined;
  /**
   * The same, leaving no trace of "no such file": webpack's file system
   * caches that answer, and then doesn't see the file put back.
   */
  isFileNow: (fileName: string) => boolean | undefined;
}

export interface FileLayer {
  /** Api-facing, real-cased. */
  fileName: string;
  contents: string;
  /** webpack's name for the file, which has no suffix ts-loader added. */
  resourcePath: string;
  /** Whether webpack's file system had `resourcePath` as a file when it was compiled. */
  wasFile: boolean;
  /**
   * The contents aren't what is on disk, so a restarted process has to be sent
   * them.
   */
  differsFromDisk: boolean;
  /** Set for a part of `resourcePath` other than its script. */
  blockName: string | undefined;
  displayFileName: string;
  /**
   * Of the webpack module the file was compiled as: its path, and the query if
   * it has one.
   */
  resource: string;
  /**
   * Set until the file is next compiled, if no loader call gave it and its
   * name is one ts-loader made up: its errors are those stored with its module.
   */
  keepsStoredErrors?: boolean;
}

/** The API has the layer for the file, or is owed it. */
interface LayeredFileRecord {
  status: 'layered';
  layer: FileLayer;
  /** Compiled since the last snapshot update, which is to carry the layer. */
  unsent: boolean;
  /**
   * The file was on disk under the name webpack watches it by when last
   * compiled, and its watcher hasn't reported it since.
   */
  seenOnDisk: boolean;
}

/**
 * It was compiled under its own name, so its layer is kept until it is put
 * back.
 */
interface RemovedFileRecord {
  status: 'removed';
  layer: FileLayer;
  /**
   * The name to hide from the API in the next snapshot update. `undefined` once
   * hidden.
   */
  pathToHide: string | undefined;
}

/** The file has no layer now. The process was given one, and keeps it. */
interface ForgottenFileRecord {
  status: 'forgotten';
  pathToHide: string | undefined;
}

export type FileLayerRecord =
  LayeredFileRecord | RemovedFileRecord | ForgottenFileRecord;

/** Changed only by the functions of fileLayers.ts. */
export interface FileLayers {
  /**
   * One for every file this process has ever been given a layer for, or is owed
   * one.
   */
  records: Map<FilePath, FileLayerRecord>;
  /** The files whose record has something for the next snapshot update. */
  owed: Set<FilePath>;
}

/**
 * What a loader call gave TypeScript of a file, as kept with the file's module.
 */
export interface CachedFileLayer {
  /** webpack's name for the file, with any suffix ts-loader added. */
  fileName: string;
  resourcePath: string;
  blockName: string | undefined;
  contents: string;
  /** `undefined` if an import was not found: the recheck then looks again. */
  directImports: readonly string[] | undefined;
}

/**
 * What belongs to one `tsgo` process. No field is optional, so that a new
 * process leaves none of the last one's behind.
 */
export interface TypeScriptProcessState {
  api: API;
  /** The process was ended on purpose, when its compiler was done with it. */
  closedWithCompiler: boolean | undefined;
  /** Makes one request of several, for `api.batch`. */
  all: typeof all;
  flattenDiagnosticMessage: typeof flattenDiagnosticMessage;
  sortAndDeduplicateDiagnostics: typeof sortAndDeduplicateDiagnostics;
  createFileSystemLayer: CreateFileSystemLayer;
  /** Parsed with `configOverrides` applied; cleared before each build. */
  overriddenConfig: ParsedCommandLine | undefined;
  transpileConfig: ParsedCommandLine | undefined;
  transpileConfigDiagnostics: readonly Diagnostic[] | undefined;
  /** The primary project's config files, as last read. */
  configFileNames: readonly string[] | undefined;
  snapshot: Snapshot | undefined;
  orphanProgram: SyntheticProgram | undefined;
  /** Cleared whenever `orphanRootFileNames` changes. */
  orphanProgramParams:
    | {
        primaryConfig: ParsedCommandLine;
        params: OrphanProgramParams;
        configuration: string;
      }
    | undefined;
  /**
   * This process replaced one that had a snapshot, so the end-of-build
   * recheck has work to do even if no file is compiled first.
   */
  recheckWithoutSnapshot: boolean;
  /**
   * This process replaced one that died, and what ts-loader had worked out
   * with that one went with it. So the next end-of-build recheck checks
   * every file of the project.
   */
  recheckEverything: boolean;
  fileLayers: FileLayers;
  /**
   * The names hidden from the API since the last end-of-build recheck, whose
   * importers it has to check again.
   */
  hiddenLayerPaths: Set<string>;
  /**
   * By the file webpack watches for each dependency, until its watcher reports
   * the file.
   */
  dependencyVersionTags: Map<FilePath, string>;
  primaryProjectOpened: boolean;
  /**
   * Forces a full rescan (`invalidateAll`) on the first updateSnapshot of a
   * build. Set when webpack can't say what changed (first build, webpack 4).
   */
  pendingInvalidation: boolean;
  /**
   * Webpack 5 watcher's changed files since the last build - a cheaper
   * alternative to `pendingInvalidation` that lets `directImportsCache`
   * survive. Consumed by the first updateSnapshot of a build.
   */
  pendingChangedFiles: ReadonlySet<string> | undefined;
  pendingRemovedFiles: ReadonlySet<string> | undefined;
  /** Kept across builds and pruned by updateSnapshot. */
  directImportsCache: Map<FilePath, readonly string[]>;
  /**
   * The files last checked with a "Cannot find module" error, whose
   * `directImportsCache` entry so lacks that import.
   */
  filesWithMissingImports: Set<FilePath>;
  /** Since the last end-of-build recheck. */
  layerOnlyFileAdded: boolean;
  projectDirectories: ProjectDirectories | undefined;
  /** Keyed by project (primary or orphan program). */
  projectFilesCache: Map<FilePath, ProjectFiles>;
  /**
   * Unlike `pendingChangedFiles`, not consumed by the first compile of a
   * build, so the end-of-build recheck can see files no loader call ever
   * touches. `undefined` when webpack can't say (the first build, or webpack 4).
   */
  watcherChangedFiles: Set<string> | undefined;
  /** What `programErrors` was read from. */
  programErrorsSource: Snapshot | ParsedCommandLine | undefined;
  programErrors: webpack.WebpackError[] | undefined;
  /** By import (mode, name and directory). */
  resolveModuleNameErrors: Map<
    string,
    { moduleName: string; containingDirectory: string; message: string }
  >;
  /**
   * What the `resolveModuleName` option gave for each import (mode, name and
   * directory) in this build; cleared before each build, as files can come
   * and go between them.
   */
  resolveModuleNameCache: Map<string, StaticModuleResolution | undefined>;
  customModuleResolver:
    { resolver: ModuleResolver; configuration: string } | undefined;
}

/** The rest is kept when the process is replaced. */
export interface TypeScriptInstance extends TypeScriptProcessState {
  resolvedFilePathCache: ResolvedFilePathCache;
  /** Real-cased, as given to the API - not a canonical key. */
  configFilePath: string;
  /**
   * The `compilerOptions`/`context` loader options, when either is set, or
   * when `resolveModuleName` is. The project the API opens from
   * tsconfig.json can't take them, so every file is then compiled in the
   * synthetic program.
   */
  configOverrides?: ConfigOverrides;
  customResolveModuleName: LoaderOptions['resolveModuleName'];
  useCaseSensitiveFileNames: boolean;
  outputPath: string | undefined;
  inputFiles: InputFiles;
  /**
   * Orphan files added to `orphanProgram` as extra roots, canonical key ->
   * api-facing name.
   */
  orphanRootFileNames: Map<FilePath, string>;
  /**
   * By webpack's name for each, until its watcher reports them back: it stops
   * watching a removed file, and one that no module imports has nothing else
   * to say that it has returned.
   */
  removedWatchedFiles: Set<string>;
  /**
   * webpack's names of the compiled files that its input file system holds and
   * the disk doesn't.
   */
  virtualResourcePaths: Set<FilePath>;
  /**
   * Api-facing names, consumed by recheckAllTransitiveDependants. Kept when
   * the process is replaced: their dependants still need that recheck.
   */
  changedFilesThisBuild: Set<string>;
}

export interface TypeScriptEmit {
  outputText: string | undefined;
  sourceMapText: string | undefined;
  /** Set, with nothing emitted, when the tsconfig is broken. */
  configParseErrorMessage: string | undefined;
}

export interface PendingTypeScriptDiagnostics {
  /** The name the errors are shown under. */
  fileName: string;
  /**
   * `undefined` for a file no loader call has compiled, whose module, if it
   * has one, is the one of the file itself.
   */
  resource?: string;
  errors: webpack.WebpackError[];
}

export interface PendingDeclarationFile {
  fileName: string;
  text: string;
  /** What webpack was given for it, kept so an unchanged file isn't written again. */
  asset?: Asset;
}

interface PendingDeclarationEmit {
  files: PendingDeclarationFile[];
  /**
   * What emitting them reported, such as an exported type that can't be written
   * out (TS4094).
   */
  errors: webpack.WebpackError[];
}

export interface ResolvedFilePathCache {
  (fileName: string): FilePath;
}

export interface TSInstance extends TypeScriptInstance {
  colors: Colors;
  loaderOptions: LoaderOptions;
  /** The `reportFiles` option, compiled; `undefined` if it filters nothing. */
  matchesReportFiles: ((fileName: string) => boolean) | undefined;
  /**
   * By the name TypeScript knows the file under, which is not always the one
   * webpack does.
   */
  pendingDiagnostics: Map<FilePath, PendingTypeScriptDiagnostics>;
  pendingDeclarationFiles: Map<FilePath, PendingDeclarationEmit>;
  /** The compiler options `pendingDeclarationFiles` was emitted with, serialized. */
  declarationOptions?: string;
}
