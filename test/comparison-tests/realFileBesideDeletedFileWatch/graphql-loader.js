// Stands in for a loader that turns a .graphql file into JavaScript.
module.exports = function (source) {
    return `module.exports = ${JSON.stringify(source.trim())};\n`;
};
