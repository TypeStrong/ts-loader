import * as path from 'path';
import type * as webpack from 'webpack';
import type {
  CompilerOptions,
  Diagnostic,
  ParsedCommandLine,
} from 'typescript/sync';

import { reportLoaderErrors } from './diagnostics';
import type {
  ConfigOverrides,
  LoaderOptions,
  TSInstance,
  TypeScriptEmit,
  TypeScriptInstance,
} from './types';

export function getConfigOverrides(
  loaderOptions: LoaderOptions,
): ConfigOverrides | undefined {
  const compilerOptions = loaderOptions.compilerOptions ?? {};
  // A custom resolver needs the synthetic program as well: the API takes
  // one there, but not on the project it opens from tsconfig.json.
  return loaderOptions.context === undefined &&
    Object.keys(compilerOptions).length === 0 &&
    (loaderOptions.resolveModuleName === undefined ||
      loaderOptions.transpileOnly)
    ? undefined
    : { compilerOptions, context: loaderOptions.context };
}

function parseConfigWithOverrides(
  typeScriptInstance: TypeScriptInstance,
  { compilerOptions, context }: ConfigOverrides,
): ParsedCommandLine {
  const { api, configFilePath } = typeScriptInstance;
  const { config, error } = api.readConfigFile(configFilePath);
  const rawConfig = (config ?? {}) as {
    compilerOptions?: Record<string, unknown>;
  };
  const parsedConfig = api.parseJsonConfigFileContent(
    {
      ...rawConfig,
      compilerOptions: { ...rawConfig.compilerOptions, ...compilerOptions },
    },
    // `configDirectory` also moves where a relative `extends` is resolved
    // from, so it's only used when `context` really is another directory.
    context === undefined ||
      path.normalize(context) === path.dirname(configFilePath)
      ? { configFileName: configFilePath }
      : { configDirectory: context },
  );
  return {
    ...parsedConfig,
    options: removeOrphanedOptions(parsedConfig.options, compilerOptions),
    ...(error ? { errors: [error] } : {}),
  };
}

/**
 * Each option with the options it needs at least one of (TS5051, TS5069).
 * Ordered so that an option dropped here is seen by the entries after it.
 */
const dependentOptions: readonly (readonly [string, ...string[]])[] = [
  ['declarationMap', 'declaration', 'composite'],
  ['declarationDir', 'declaration', 'composite'],
  ['emitDeclarationOnly', 'declaration', 'composite'],
  ['inlineSources', 'sourceMap', 'inlineSourceMap'],
  ['sourceRoot', 'sourceMap', 'inlineSourceMap'],
  ['mapRoot', 'sourceMap', 'declarationMap'],
];

/**
 * When the `compilerOptions` loader option leaves an option off, the options
 * that then have nothing they need are dropped with it, so one override is
 * enough. An option the override sets itself is kept, and so errors.
 */
function removeOrphanedOptions(
  options: CompilerOptions,
  overrides: Record<string, unknown>,
): CompilerOptions {
  const remaining: Record<string, unknown> = { ...options };
  // The ones the override names, and each one dropped here because of them.
  const turnedOff = new Set(Object.keys(overrides));
  for (const [dependentOption, ...neededOptions] of dependentOptions) {
    if (
      !(dependentOption in overrides) &&
      neededOptions.some(option => turnedOff.has(option)) &&
      !neededOptions.some(option => remaining[option])
    ) {
      // Only an option that was set carries the chain on.
      if (dependentOption in remaining) {
        turnedOff.add(dependentOption);
      }
      delete remaining[dependentOption];
    }
  }
  return remaining;
}

export function parseProjectConfig(
  typeScriptInstance: TypeScriptInstance,
): ParsedCommandLine {
  return (
    getOverriddenConfig(typeScriptInstance) ??
    typeScriptInstance.api.parseConfigFile(typeScriptInstance.configFilePath)
  );
}

export function getOverriddenConfig(
  typeScriptInstance: TypeScriptInstance,
): ParsedCommandLine | undefined {
  if (typeScriptInstance.configOverrides === undefined) {
    return undefined;
  }
  typeScriptInstance.overriddenConfig ??= parseConfigWithOverrides(
    typeScriptInstance,
    typeScriptInstance.configOverrides,
  );
  return typeScriptInstance.overriddenConfig;
}

/**
 * A hard failure, as in classic ts-loader. The message is returned, not
 * thrown: see `loader` in index.ts. The errors stored for the file go: they
 * are of an earlier build, and reporting them would take these off the
 * compilation.
 */
export function failWithConfigErrors(
  instance: TSInstance,
  loaderContext: webpack.LoaderContext<LoaderOptions>,
  configFileParsingDiagnostics: readonly Diagnostic[],
  apiFileName?: string,
): TypeScriptEmit {
  if (apiFileName !== undefined) {
    instance.pendingDiagnostics.delete(
      instance.resolvedFilePathCache(apiFileName),
    );
  }
  reportLoaderErrors(instance, loaderContext, configFileParsingDiagnostics, {
    fallbackFile: instance.configFilePath,
  });

  return {
    outputText: undefined,
    sourceMapText: undefined,
    configParseErrorMessage: instance.colors.red(
      'error while parsing tsconfig.json',
    ),
  };
}
