import type * as webpack from 'webpack';

import type { TSInstance } from './types';

const cache = new WeakMap<webpack.Compiler, Map<string, TSInstance>>();

export function getTSInstanceFromCache(
  compiler: webpack.Compiler,
  name: string,
): TSInstance | undefined {
  return cache.get(compiler)?.get(name);
}

export function setTSInstanceInCache(
  compiler: webpack.Compiler,
  name: string,
  instance: TSInstance,
) {
  let instances = cache.get(compiler);
  if (!instances) {
    instances = new Map();
    cache.set(compiler, instances);
  }
  instances.set(name, instance);
}
