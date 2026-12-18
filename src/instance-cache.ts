import type * as webpack from 'webpack';

import { getOrCreate } from './loaderUtils';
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
  getOrCreate(cache, compiler, () => new Map()).set(name, instance);
}
