import { dep } from './dep';
import { other } from './other';

const value: Shared = { dep, other };

console.log(value);
