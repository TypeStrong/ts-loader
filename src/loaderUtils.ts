import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as webpack from 'webpack';
import type {
  AnyAPIRequestGenerator,
  API,
  ExecutedGeneratorsResults,
} from 'typescript/sync';

import type {
  FileLocation,
  FilePath,
  LoaderOptions,
  TypeScriptInstance,
} from './types';

export const isWebpack5 = webpack.version.startsWith('5.');

interface LoaderUtilsModule {
  getOptions<T>(loaderContext: { query: string }): T;
}
let loaderUtils: LoaderUtilsModule | undefined;

export function getOptions(
  loaderContext: webpack.LoaderContext<LoaderOptions>,
) {
  if (isWebpack5) {
    return loaderContext.getOptions();
  }

  if (!loaderUtils) {
    try {
      loaderUtils = module.require('loader-utils') as LoaderUtilsModule;
    } catch {
      throw new Error(
        'ts-loader requires loader-utils to be installed when used with webpack 4.',
      );
    }
  }

  return (
    loaderUtils.getOptions<LoaderOptions>(loaderContext as never) ||
    ({} as LoaderOptions)
  );
}

export function addErrorToModule(
  module: webpack.Module,
  error: webpack.WebpackError,
) {
  if (isWebpack5) {
    module.addError(error);
  } else {
    (module as unknown as Webpack4Module).errors.push(error);
  }
}

interface Webpack4Module {
  errors: webpack.WebpackError[];
}

export function getModuleErrors(
  module: webpack.Module,
): Iterable<webpack.WebpackError> {
  const errors = isWebpack5
    ? // webpack 5.114 types these as Error[].
      (module.getErrors() as Iterable<webpack.WebpackError> | undefined)
    : (module as unknown as Webpack4Module).errors;
  return errors ?? [];
}

export function setModuleErrors(
  module: webpack.Module,
  errors: webpack.WebpackError[],
) {
  if (isWebpack5) {
    // webpack 5 can only clear a module's warnings along with its errors.
    const warnings = Array.from(module.getWarnings() ?? []);
    module.clearWarningsAndErrors();
    warnings.forEach(warning => module.addWarning(warning));
    errors.forEach(error => module.addError(error));
  } else {
    (module as unknown as Webpack4Module).errors = errors;
  }
}

/** Always true on webpack 4, which has no persistent cache to restore from. */
export function wasModuleBuilt(
  compilation: webpack.Compilation,
  module: webpack.Module,
) {
  return !isWebpack5 || compilation.builtModules.has(module);
}

interface ResourceParts {
  path: string;
  /** With its `?`, or empty. */
  query: string;
}

/**
 * A module's `resource` is webpack's request and not a path: a query and a
 * fragment can follow the path in it, and webpack 5 writes a `#` of the path
 * or the query as `\0#`. webpack 4 knows no fragment, and escapes nothing.
 */
export function parseResource(resource: string): ResourceParts {
  if (!isWebpack5) {
    const queryStart = resource.indexOf('?');
    return queryStart === -1
      ? { path: resource, query: '' }
      : {
          path: resource.slice(0, queryStart),
          query: resource.slice(queryStart),
        };
  }
  // As webpack's parseResource.
  const [, escapedPath, escapedQuery = ''] =
    /^((?:\0.|[^?#\0])*)(\?(?:\0.|[^#\0])*)?/.exec(resource)!;
  return {
    path: escapedPath.replace(/\0(.)/g, '$1'),
    query: escapedQuery.replace(/\0(.)/g, '$1'),
  };
}

interface Webpack4Asset {
  source(): string;
  size(): number;
}

export type Asset = webpack.sources.Source | Webpack4Asset;

export function createAsset(text: string): Asset {
  return isWebpack5
    ? new webpack.sources.RawSource(text)
    : {
        source: () => text,
        size: () => Buffer.byteLength(text, 'utf8'),
      };
}

/**
 * webpack only skips writing a file when it is given the asset it wrote there
 * before. Given a new one, it writes the file again without comparing the two.
 */
export function emitAsset(
  compilation: webpack.Compilation,
  assetPath: string,
  asset: Asset,
) {
  if (isWebpack5) {
    compilation.emitAsset(assetPath, asset as webpack.sources.Source);
  } else {
    (compilation as unknown as { assets: Record<string, Asset> }).assets[
      assetPath
    ] = asset;
  }
}

/** webpack 5 tracks config files as build dependencies; webpack 4 can't. */
export function addConfigDependency(
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  configFileName: string,
) {
  if (isWebpack5) {
    loaderContext.addBuildDependency(configFileName);
  } else {
    loaderContext.addDependency(configFileName);
  }
}

export function makeError(
  loaderOptions: LoaderOptions,
  message: string,
  file: string,
  location?: FileLocation,
  endLocation?: FileLocation,
): webpack.WebpackError {
  const loc =
    location === undefined
      ? undefined
      : makeWebpackLocation(location, endLocation);
  const details = tsLoaderSource(loaderOptions);

  if (isWebpack5) {
    const error = new webpack.WebpackError(message);
    error.file = file;
    error.loc = loc ?? { name: file };
    error.details = details;

    return error;
  }

  return {
    message,
    file,
    loc,
    location,
    details,
  } as unknown as webpack.WebpackError;
}

interface WebpackSourcePosition {
  line: number;
  column?: number;
}

function makeWebpackLocation(
  location: FileLocation,
  endLocation?: FileLocation,
) {
  const start: WebpackSourcePosition = {
    line: location.line,
    column: location.character - 1,
  };
  const end: WebpackSourcePosition | undefined =
    endLocation === undefined
      ? undefined
      : { line: endLocation.line, column: endLocation.character - 1 };
  return { start, end };
}

export function tsLoaderSource(loaderOptions: LoaderOptions) {
  return `ts-loader-${loaderOptions.instance}`;
}

/**
 * What marks the copy of an error that is kept with a module other than its
 * file's: see storeProjectErrorsWithModule.
 */
export function tsLoaderProjectSource(loaderOptions: LoaderOptions) {
  return `${tsLoaderSource(loaderOptions)}-project`;
}

/** The same for the same text, in any process. */
export function toContentVersionTag(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
}

export function isInNodeModules(fileName: string): boolean {
  return fileName.indexOf('node_modules') !== -1;
}

export function toForwardSlashPath(fileName: string): string {
  return fileName.replace(/\\/g, '/');
}

export function toAssetPath(outputPath: string, fileName: string): string {
  return toForwardSlashPath(path.relative(outputPath, fileName));
}

interface MapLike<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): unknown;
}

export function getOrCreate<K, V>(
  map: MapLike<K, V>,
  key: K,
  create: () => V,
): V {
  let value = map.get(key);
  if (value === undefined) {
    value = create();
    map.set(key, value);
  }
  return value;
}

/**
 * As the TypeScript process would read it, which is from the disk whatever
 * webpack's input file system holds.
 */
export function readDiskFile(fileName: string): string | undefined {
  try {
    // webpack strips a byte order mark before a loader sees the file.
    return fs.readFileSync(fileName, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return undefined;
  }
}

/**
 * A chunk at a time bounds the size of each batched request and of its
 * response. `batch` also takes its requests as arguments, and Node.js can't
 * pass much over 100,000 of those.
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
