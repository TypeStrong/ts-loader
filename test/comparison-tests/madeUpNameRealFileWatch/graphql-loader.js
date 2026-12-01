// Stands in for a loader that turns a .graphql file into TypeScript.
module.exports = function (source) {
    return `export const document: number = ${JSON.stringify(source.trim())};\n`;
};
