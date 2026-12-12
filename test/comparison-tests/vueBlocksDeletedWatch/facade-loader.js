const path = require('path');

// Stands in for what vue-loader makes of the file itself: a module that
// imports each block as a request for the same file with a query.
module.exports = function () {
    const request = JSON.stringify('./' + path.basename(this.resourcePath));
    return [
        `import script from ${request.slice(0, -1)}?vue&type=script&lang=ts";`,
        `import { render } from ${request.slice(0, -1)}?vue&type=template&ts=true";`,
        'export default { ...script, render };',
        ''
    ].join('\n');
};
