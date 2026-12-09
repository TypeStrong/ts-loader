import * as crypto from 'crypto';
import * as path from 'path';
import * as webpack from 'webpack';

import type { FileLocation, LoaderOptions } from './types';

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
    module.errors.push(error);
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
 * Stands for a file's text in what webpack hashes with a module
 * (`buildMeta`): the same for the same text, in any process.
 */
export function toContentVersionTag(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
}

export function isInNodeModules(fileName: string): boolean {
  return fileName.indexOf('node_modules') !== -1;
}

export function toForwardSlashPath(fileName: string): string {
  return fileName.replace(/\\/g, '/');
}

/** The name webpack emits `fileName` under: relative to its output path. */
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
