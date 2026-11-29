import type * as webpack from 'webpack';

import type { TSInstance } from './types';

/** Stands in for the compiler when a loader context has none. */
const marker = {} as webpack.Compiler;

const cache = new WeakMap<webpack.Compiler, Map<string, TSInstance>>();

function getInstances(compiler: webpack.Compiler | undefined) {
  const key = compiler ?? marker;
  let instances = cache.get(key);
  if (!instances) {
    instances = new Map();
    cache.set(key, instances);
  }
  return instances;
}

export function getTSInstanceFromCache(
  compiler: webpack.Compiler | undefined,
  name: string,
): TSInstance | undefined {
  return getInstances(compiler).get(name);
}

export function setTSInstanceInCache(
  compiler: webpack.Compiler | undefined,
  name: string,
  instance: TSInstance,
) {
  getInstances(compiler).set(name, instance);
}
