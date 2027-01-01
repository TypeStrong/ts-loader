const webpack = require('webpack');

// Compiles inner.js in a compiler made from this module's, and only then
// gives the module its source, so that late.ts is compiled after it.
module.exports = function () {
    const callback = this.async();
    const innerCompiler = this._compilation.createChildCompiler(
        'inner',
        { filename: 'inner.js' },
        [new webpack.EntryPlugin(this.rootContext, './inner.js', { name: 'inner' })]
    );
    innerCompiler.runAsChild(err => callback(err, "require('./late');"));
};
