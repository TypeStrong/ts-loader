import type { Count } from './types';

const workers: Count = 'one';

export const Worker = class {
    private count() {
        return workers;
    }
};
