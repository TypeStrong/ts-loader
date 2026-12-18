const path = require('path');

// Stands in for vue-loader's pitcher: the module of a block's request only
// re-exports a second module, of the same resource, whose request names the
// other loaders inline. Only that second module reaches ts-loader.
module.exports = function (source) {
    return source;
};

module.exports.pitch = function () {
    const toRelative = file =>
        './' + path.relative(this.context, file).replace(/\\/g, '/');
    const request = [
        ...this.loaders
            .filter(loader => loader.path !== __filename)
            .map(loader => toRelative(loader.path) + loader.query),
        toRelative(this.resourcePath) + this.resourceQuery
    ].join('!');
    return `export { default } from ${JSON.stringify('-!' + request)};\n`;
};
