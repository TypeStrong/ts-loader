const typescript = require('typescript/sync');

function getProgram(tsconfigPath) {
    const api = new typescript.API();
    const snapshot = api.createSnapshot({ openProjects: [tsconfigPath] });
    const project = snapshot.getConfiguredProject(tsconfigPath);
    if (!project) {
        throw new Error("Error building project");
    }
    return project.program;
}

function getPreEmitDiagnostics(program) {
    return []
        .concat(program.getConfigFileParsingDiagnostics())
        .concat(program.getProgramDiagnostics())
        .concat(program.getGlobalDiagnostics())
        .concat(program.getSyntacticDiagnostics())
        .concat(program.getBindDiagnostics())
        .concat(program.getSemanticDiagnostics())
        .concat(program.getDeclarationDiagnostics());
}

function formatDiagnostic(program, diagnostic) {
    if (!diagnostic.fileName) {
        return `TS${diagnostic.code}: ${diagnostic.text}\n`;
    }

    const sourceFile = program.getSourceFile(diagnostic.fileName);
    const lineAndCharacter =
        sourceFile && diagnostic.pos >= 0
            ? sourceFile.getLineAndCharacterOfPosition(diagnostic.pos)
            : undefined;

    return `${diagnostic.fileName}${lineAndCharacter
        ? `(${lineAndCharacter.line + 1},${lineAndCharacter.character + 1})`
        : ''
        }: TS${diagnostic.code}: ${diagnostic.text}\n`;
}

module.exports = {
    getProgram, 
    formatDiagnostic,
    getPreEmitDiagnostics,
};
