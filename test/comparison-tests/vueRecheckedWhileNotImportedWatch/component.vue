import type { Name } from './types';

const name: Name = 'component';

export default { name };
// template
import type { Name } from './types';

export function render(): Name {
  return 'hello';
}
