// Stands in for a loader that turns a .txt file into TypeScript.
module.exports = function (source) {
    return `export default { text: ${JSON.stringify(source.trim())} };\n`;
};
