declare const require: (request: string) => unknown;

require('./spawned.txt');

export const worker: string = 'worker';
