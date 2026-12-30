const path = require('path');

// Stands in for what vue-loader makes of the file itself: a module that
// imports the script block as a request for the same file with a query.
module.exports = function () {
    const request = './' + path.basename(this.resourcePath);
    return [
        `import script from ${JSON.stringify(request + '?vue&type=script&lang=ts')};`,
        'export default script;',
        ''
    ].join('\n');
};
