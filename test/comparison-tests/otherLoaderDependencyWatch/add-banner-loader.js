const fs = require('fs');
const path = require('path');

module.exports = function (contents) {
    const bannerPath = path.join(path.dirname(this.resourcePath), 'banner.txt');
    this.addDependency(bannerPath);
    const banner = fs.readFileSync(bannerPath, 'utf8').trim();
    return contents.replace('BANNER', banner);
};
