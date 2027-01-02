const state = require('./state');

// Gives b.ts another type in the second build, as an edit would: webpack
// builds it again then, and not after that.
module.exports = function (source) {
    this.cacheable(state.changed);
    return state.changed ? source.replace('number = 1', "string = 'one'") : source;
};
