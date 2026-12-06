// Stands in for a loader that reports errors of its own on the module
// ts-loader compiles, as a linter's does.
module.exports = function (source) {
    this.emitError(new Error('lint: no components named linted'));
    return source;
};
