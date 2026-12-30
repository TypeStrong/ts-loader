const webpack = require('webpack');

// Compiles inner.js in a compiler made from the one compiling this module, and
// only then gives the module its source: an import of late.ts, which ts-loader
// so compiles after that compiler is done.
module.exports = function () {
    const callback = this.async();
    const innerCompiler = this._compilation.createChildCompiler(
        'inner',
        { filename: 'inner.js' },
        [new webpack.EntryPlugin(this.rootContext, './inner.js', { name: 'inner' })]
    );
    innerCompiler.runAsChild(err => callback(err, "require('./late');"));
};
