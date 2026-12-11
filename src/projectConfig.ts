import * as path from 'path';
import type { CompilerOptions, ParsedCommandLine } from 'typescript/sync';

import type {
  ConfigOverrides,
  LoaderOptions,
  TypeScriptInstance,
} from './types';

export function getConfigOverrides(
  loaderOptions: LoaderOptions,
): ConfigOverrides | undefined {
  const compilerOptions = loaderOptions.compilerOptions ?? {};
  return loaderOptions.context === undefined &&
    Object.keys(compilerOptions).length === 0
    ? undefined
    : { compilerOptions, context: loaderOptions.context };
}

/**
 * The project's config with the `compilerOptions` loader option merged over
 * tsconfig.json's own, and relative paths resolved against `context`.
 */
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
 * When the `compilerOptions` loader option names an option and leaves it
 * off, the options that then have nothing they need are dropped with it, so
 * one override is enough. An option the override sets itself is kept, and
 * so errors if it lacks what it needs.
 */
function removeOrphanedOptions(
  options: CompilerOptions,
  overrides: Record<string, unknown>,
): CompilerOptions {
  const remaining: Record<string, unknown> = { ...options };
  // The options the override is responsible for being off: the ones it
  // names, and each one dropped here because of them.
  const turnedOff = new Set(Object.keys(overrides));
  for (const [dependentOption, ...neededOptions] of dependentOptions) {
    if (
      !(dependentOption in overrides) &&
      neededOptions.some(option => turnedOff.has(option)) &&
      !neededOptions.some(option => remaining[option])
    ) {
      // Only an option that was set carries the chain on: an unset one
      // wasn't turned off by anything.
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

/** `undefined` unless `compilerOptions` or `context` is set. */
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
