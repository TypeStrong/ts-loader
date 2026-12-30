const path = require('path');

// Stands in for what vue-loader makes of the file itself: a module that
// imports each block the file has, as a request for the same file with a query.
module.exports = function (source) {
    const request = './' + path.basename(this.resourcePath);
    return [
        `import script from ${JSON.stringify(request + '?vue&type=script&lang=ts')};`,
        source.includes('// template\n')
            ? `import { render } from ${JSON.stringify(request + '?vue&type=template&ts=true')};`
            : 'const render = undefined;',
        'export default { ...script, render };',
        ''
    ].join('\n');
};
