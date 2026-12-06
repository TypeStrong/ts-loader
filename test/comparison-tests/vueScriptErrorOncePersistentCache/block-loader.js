// Stands in for vue-loader's handling of one block of a single-file
// component: the request's query says which block to hand on. It also
// reports an error of its own, as a linter run on the block would.
module.exports = function (source) {
    this.emitError(new Error('lint: an error from another loader'));
    const [script, template] = source.split('// template\n');
    return new URLSearchParams(this.resourceQuery.slice(1)).get('type') === 'template'
        ? template
        : script;
};
