// Stands in for vue-loader's handling of one block of a single-file
// component: the request's query says which block to hand on.
module.exports = function (source) {
    const [script, template] = source.split('// template\n');
    return new URLSearchParams(this.resourceQuery.slice(1)).get('type') === 'template'
        ? template
        : script;
};
