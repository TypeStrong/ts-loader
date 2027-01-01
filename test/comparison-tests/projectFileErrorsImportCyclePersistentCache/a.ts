import { app } from './app';

export const a = (): number => 1;
export const viaApp = (): number => app();
