import child from './child.vue';

const count: number = child.anything;

export default { name: 'component', count };
// template
export function render(): string {
  return 'hello';
}
