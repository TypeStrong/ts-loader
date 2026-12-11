import type { Diagnostic, Program } from 'typescript/sync';

import { getOrCreate, toFilePaths } from './loaderUtils';
import type { SourceFileNames, TypeScriptInstance } from './types';

/**
 * What has been asked of a program, kept for as long as the program lasts:
 * each answer costs a round trip, and a snapshot's programs don't change
 * (a new snapshot has new `Program` objects). Asked for on every compiled
 * file, the file list was over half the time of a 4800-file build.
 */
interface ProgramInfo {
  sourceFileNames?: SourceFileNames;
  configFileParsingDiagnostics?: readonly Diagnostic[];
  configFileNames?: readonly string[];
}

const programInfos = new WeakMap<Program, ProgramInfo>();

function getProgramInfo(program: Program): ProgramInfo {
  return getOrCreate(programInfos, program, (): ProgramInfo => ({}));
}

export function getSourceFileNames(
  typeScriptInstance: TypeScriptInstance,
  program: Program,
): SourceFileNames {
  const programInfo = getProgramInfo(program);
  if (programInfo.sourceFileNames === undefined) {
    const fileNames = program.getSourceFileNames();
    programInfo.sourceFileNames = {
      fileNames,
      filePaths: toFilePaths(typeScriptInstance, fileNames),
    };
  }
  return programInfo.sourceFileNames;
}

export function getConfigFileParsingDiagnostics(
  program: Program,
): readonly Diagnostic[] {
  return (getProgramInfo(program).configFileParsingDiagnostics ??=
    program.getConfigFileParsingDiagnostics());
}

export function getConfigFileNames(program: Program): readonly string[] {
  return (getProgramInfo(program).configFileNames ??=
    program.getConfigFileNames());
}
