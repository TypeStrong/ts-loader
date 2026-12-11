import type { Colors } from './colors';
import type {
  all,
  API,
  Diagnostic,
  flattenDiagnosticMessage,
  ParsedCommandLine,
  Snapshot,
  sortAndDeduplicateDiagnostics,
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
 * on case-insensitive filesystems. Not for passing to the API (see
 * `TypeScriptInstance.configFilePath`).
 *
 * The form to compare names in: the API's name for a file and webpack's can
 * differ in slashes and in case on Windows, and have the same key.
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
  useCaseSensitiveFileNames?: boolean;
}

export interface SyntheticProgram {
  id: SyntheticProjectId;
  /**
   * The root files/options it was last (re)configured with, serialized - a
   * mismatch against the current ones means it needs reconfiguring.
   */
  configuration: string;
}

export interface SourceFileNames {
  fileNames: readonly string[];
  /** The same files, by canonical key. */
  filePaths: ReadonlySet<FilePath>;
}

/** A project's files as last classified - see getProjectFiles. */
export interface ProjectFiles {
  /** The program's file list this was worked out from. */
  sourceFileNames: SourceFileNames;
  /** Without default-lib and external-library files. */
  fileNames: readonly string[];
  /** The declaration files among `fileNames`. */
  dtsFileNames: readonly string[];
  /**
   * The external-library files outside node_modules, by canonical key - see
   * isLinkedLibraryFile.
   */
  linkedLibraryFilePaths: ReadonlySet<FilePath>;
}

interface OrphanProgramParams {
  rootFiles: string[];
  compilerOptions: ParsedCommandLine['options'];
  options: { projectReferences: ParsedCommandLine['projectReferences'] };
}

export interface ConfigOverrides {
  compilerOptions: Record<string, unknown>;
  context?: string;
}

interface ProjectDirectories {
  /** The file list the check was last set up for. */
  fileNames: readonly string[];
  /** `undefined` where the directories can't be watched - see addDirectoryTree. */
  modifiedTimes: Map<string, number> | undefined;
  /** webpack's output directory, when it's left out of the walk. */
  skippedDirectory: string | undefined;
  /** A walk has failed; kept for the life of the instance. */
  unwatchable: boolean;
}

export type CreateFileSystemLayer = typeof createFileSystemLayer;

/**
 * webpack's input file system, which can hold files that aren't on disk
 * (virtual modules, an in-memory file system).
 */
export interface InputFiles {
  /** `undefined` if it can't be told: asking failed with an error code that isn't "no such file". */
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
   * The contents aren't what is on disk (another loader ran first, or the
   * file only exists as a layer), so a restarted process has to be sent them.
   */
  differsFromDisk: boolean;
  /**
   * Set for a part of `resourcePath` other than its script - see
   * getVueBlockName.
   */
  blockName: string | undefined;
  /** The name the file's errors are shown under. */
  displayFileName: string;
  /**
   * The resource of the webpack module the file was compiled as: its path,
   * and the query if it has one, as a Vue block does.
   */
  resource: string;
  /**
   * Set until the file is next compiled, if no loader call gave it and its
   * name is one ts-loader made up: its errors are those stored with its
   * module, unless a change reaches it - see restoreCachedFileLayers.
   */
  keepsStoredErrors?: boolean;
}

/** The API has the layer for the file, or is owed it. */
interface LayeredFileRecord {
  status: 'layered';
  /** As the file was last compiled. */
  layer: FileLayer;
  /** Compiled since the last snapshot update, which is to carry the layer. */
  unsent: boolean;
  /**
   * The file was on disk under the name webpack watches it by when last
   * compiled, and its watcher hasn't reported it since - see stageFileLayer.
   */
  seenOnDisk: boolean;
}

/**
 * The file was removed. It was compiled under its own name, so its layer is
 * kept until it is put back - see refreshChangedFileLayers.
 */
interface RemovedFileRecord {
  status: 'removed';
  layer: FileLayer;
  /**
   * The name to hide from the API in the next snapshot update, as given to
   * the API - see forgetRemovedFileLayers. `undefined` once hidden.
   */
  pathToHide: string | undefined;
}

/** The file has no layer now. The process was given one, and keeps it. */
interface ForgottenFileRecord {
  status: 'forgotten';
  /** As for a removed file. */
  pathToHide: string | undefined;
}

export type FileLayerRecord =
  LayeredFileRecord | RemovedFileRecord | ForgottenFileRecord;

/** Changed only by the functions of fileLayers.ts. */
export interface FileLayers {
  /**
   * One for every file this process has ever been given a layer for, or is
   * owed one, by the canonical key of the layer's name.
   */
  records: Map<FilePath, FileLayerRecord>;
  /** The files whose record has something for the next snapshot update. */
  owed: Set<FilePath>;
}

/**
 * What a loader call gave TypeScript of a file, as kept with the file's
 * module - see restoreCachedFileLayers.
 */
export interface CachedFileLayer {
  /** webpack's name for the file, with any suffix ts-loader added. */
  fileName: string;
  resourcePath: string;
  /** See getVueBlockName. */
  blockName: string | undefined;
  contents: string;
  /**
   * The project files it imported when it was compiled. `undefined` if an
   * import was not found: the recheck then looks again - see
   * forgetImportsNewFilesMaySatisfy.
   */
  directImports: readonly string[] | undefined;
}

/**
 * What belongs to one `tsgo` process, and is made again when the process
 * is replaced - see replaceTypeScriptApi. No field is optional, so that a
 * new process leaves none of the last one's behind.
 */
export interface TypeScriptProcessState {
  api: API;
  /**
   * The process was ended on purpose, when its compiler was done with it -
   * see closeTypeScriptApiWithCompiler.
   */
  closedWithCompiler: boolean | undefined;
  /** The API's own: makes one request of several, for `api.batch`. */
  all: typeof all;
  flattenDiagnosticMessage: typeof flattenDiagnosticMessage;
  sortAndDeduplicateDiagnostics: typeof sortAndDeduplicateDiagnostics;
  createFileSystemLayer: CreateFileSystemLayer;
  /** Parsed with `configOverrides` applied; cleared before each build. */
  overriddenConfig: ParsedCommandLine | undefined;
  transpileConfig: ParsedCommandLine | undefined;
  transpileConfigDiagnostics: readonly Diagnostic[] | undefined;
  /** The primary project's config files, as last read - see updateSnapshot. */
  configFileNames: readonly string[] | undefined;
  /**
   * The current snapshot, refreshed by updateSnapshot and layered onto per
   * file by layerFileContents.
   */
  snapshot: Snapshot | undefined;
  /** See ensureOrphanProgram. */
  orphanProgram: SyntheticProgram | undefined;
  /**
   * What the orphan program was last asked to be, for the config it was
   * worked out from. Cleared whenever `orphanRootFileNames` changes.
   */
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
   * with that one went with it: which files import which, and what a
   * recheck that failed had left to check. So the next end-of-build recheck
   * checks every file of the project.
   */
  recheckEverything: boolean;
  /** What the process has been given of each file - see FileLayers. */
  fileLayers: FileLayers;
  /**
   * The names hidden from the API (see `pathToHide`) since the last
   * end-of-build recheck, whose importers it has to check again.
   */
  hiddenLayerPaths: Set<string>;
  /**
   * The version tags of the files that compiled files depend on, by the
   * file webpack watches for each, until its watcher reports the file -
   * see getDependencyVersionTag.
   */
  dependencyVersionTags: Map<FilePath, string>;
  primaryProjectOpened: boolean;
  /**
   * Forces a full rescan (`invalidateAll`) on the first updateSnapshot of a
   * build. Set on creation and by the `compile` hook when webpack can't say
   * what changed (first build, webpack 4).
   */
  pendingInvalidation: boolean;
  /**
   * Webpack 5 watcher's changed files since the last build, set by the
   * `compile` hook - a cheaper, targeted alternative to `pendingInvalidation`
   * that lets `directImportsCache` survive. Consumed by the first
   * updateSnapshot of a build.
   */
  pendingChangedFiles: ReadonlySet<string> | undefined;
  pendingRemovedFiles: ReadonlySet<string> | undefined;
  /**
   * Each project file's direct resolved imports (see getDirectResolvedImports),
   * kept across builds and pruned by updateSnapshot.
   */
  directImportsCache: Map<FilePath, readonly string[]>;
  /**
   * The files last checked with a "Cannot find module" error, whose
   * `directImportsCache` entry so lacks that import - see
   * forgetImportsNewFilesMaySatisfy.
   */
  filesWithMissingImports: Set<FilePath>;
  /**
   * A file that isn't on disk has been layered for the first time since the
   * last end-of-build recheck.
   */
  layerOnlyFileAdded: boolean;
  /**
   * The directories new project files could appear in, with their modified
   * times as last seen - see haveProjectDirectoriesChanged.
   */
  projectDirectories: ProjectDirectories | undefined;
  /** Keyed by project (primary or orphan program) - see getProjectFiles. */
  projectFilesCache: Map<FilePath, ProjectFiles>;
  /**
   * Every file webpack's watcher reported changed or removed since the last
   * recheckAllTransitiveDependants - unlike `pendingChangedFiles`/
   * `pendingRemovedFiles`, not consumed by the first compile of a build, so
   * the end-of-build recheck can see files no loader call ever touches.
   * `undefined` when webpack can't say (the first build, or webpack 4).
   */
  watcherChangedFiles: Set<string> | undefined;
  /** What `programErrors` was read from - see recordProgramDiagnostics. */
  programErrorsSource: Snapshot | ParsedCommandLine | undefined;
  programErrors: webpack.WebpackError[] | undefined;
}

/** The rest is kept when the process is replaced. */
export interface TypeScriptInstance extends TypeScriptProcessState {
  resolvedFilePathCache: ResolvedFilePathCache;
  /** Real-cased, as given to the API - not a canonical key (see FilePath). */
  configFilePath: string;
  /**
   * The `compilerOptions`/`context` loader options, when either is set. The
   * project the API opens from tsconfig.json can't take them, so every file
   * is then compiled in the synthetic program - see getOverriddenConfig.
   */
  configOverrides?: ConfigOverrides;
  useCaseSensitiveFileNames: boolean;
  /** webpack's `output.path` - see haveProjectDirectoriesChanged. */
  outputPath: string | undefined;
  inputFiles: InputFiles;
  /**
   * Orphan files that had to be added to `orphanProgram` as extra roots,
   * canonical key -> api-facing name.
   */
  orphanRootFileNames: Map<FilePath, string>;
  /**
   * The project's files that webpack's watcher reported as removed, by its
   * name for each, until it reports them back: it stops watching a removed
   * file, and one that no module imports has nothing else to say that it has
   * returned.
   */
  removedWatchedFiles: Set<string>;
  /**
   * webpack's names of the compiled files that its input file system holds
   * and the disk doesn't (virtual modules).
   */
  virtualResourcePaths: Set<FilePath>;
  /**
   * Api-facing names of files compiled this build, consumed by
   * recheckAllTransitiveDependants at the end of the build. Kept when the
   * process is replaced: their dependants still need that recheck.
   */
  changedFilesThisBuild: Set<string>;
}

/** What a loader call gets back for a file - see getTypeScriptEmit. */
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
   * The resource of the webpack module the file was compiled as - see
   * `FileLayer.resource`. `undefined` for a file no loader call has
   * compiled, whose module, if it has one, is the one of the file itself.
   */
  resource?: string;
  errors: webpack.WebpackError[];
}

interface PendingDeclarationFile {
  fileName: string;
  text: string;
}

interface PendingDeclarationEmit {
  files: PendingDeclarationFile[];
  /**
   * What emitting them reported, such as an exported type that can't be
   * written out (TS4094). Reported with the file's other errors - see
   * reportPendingTypeScriptDiagnostics.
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
   * By the name TypeScript knows the file under, which is not always the
   * one webpack does - see toApiFacingFileName.
   */
  pendingDiagnostics: Map<FilePath, PendingTypeScriptDiagnostics>;
  pendingDeclarationFiles: Map<FilePath, PendingDeclarationEmit>;
  /** The compiler options `pendingDeclarationFiles` was emitted with, serialized. */
  declarationOptions?: string;
}
