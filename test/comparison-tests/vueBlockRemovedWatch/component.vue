const component: { name: string } = { name: 'component' };

export default component;
// template
import type { Rendered } from './types';

export function render(): Rendered {
  return 'hello';
}
