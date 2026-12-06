// Reports an error of its own, as a linter run on the file would.
module.exports = function (source) {
    this.emitError(new Error('lint: an error from another loader'));
    return source;
};
