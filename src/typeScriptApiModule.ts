import { EOL } from 'os';
import type { API, APIOptions } from 'typescript/sync';

import type { CreateFileSystemLayer, TypeScriptInstance } from './types';

export interface TypeScriptApiModule {
  API: new (options?: APIOptions) => API;
  all: TypeScriptInstance['all'];
  flattenDiagnosticMessage: TypeScriptInstance['flattenDiagnosticMessage'];
  sortAndDeduplicateDiagnostics: TypeScriptInstance['sortAndDeduplicateDiagnostics'];
  createFileSystemLayer: CreateFileSystemLayer;
}

export function loadTypeScriptApiModule(
  compilerPackage: string,
): TypeScriptApiModule {
  let specifier = `${compilerPackage}/sync`;

  // Loaded here, not by a top-level import: on a Node.js or TypeScript that
  // can't load them, that would fail before the errors below could explain.
  try {
    const {
      API,
      all,
      flattenDiagnosticMessage,
      sortAndDeduplicateDiagnostics,
    } = require(specifier) as TypeScriptApiModule;
    specifier = `${compilerPackage}/fs`;
    const { createFileSystemLayer } = require(specifier) as TypeScriptApiModule;
    return {
      API,
      all,
      flattenDiagnosticMessage,
      sortAndDeduplicateDiagnostics,
      createFileSystemLayer,
    };
  } catch (error) {
    const loadError = `Could not load the TypeScript API from "${specifier}": ${
      error instanceof Error ? error.message : String(error)
    }`;
    // `typescript/sync` is an ES module, which Node.js before 22.12 can't
    // `require`. Whatever the error there, the fix is a newer Node.js.
    const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
    const version = getCompilerVersion(compilerPackage);
    if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 12)) {
      // Said together, or the second is only learnt after fixing the first.
      const typeScriptHint =
        version === undefined
          ? ` It also needs TypeScript 7.1 or later, and "${compilerPackage}" could not be found.`
          : isTypeScript71OrLater(version)
            ? ''
            : ` It also needs TypeScript 7.1 or later; "${compilerPackage}" is version ${version}. For earlier versions of TypeScript, use ts-loader 9.`;
      throw new Error(
        `ts-loader needs Node.js 22.12 or later; this is Node.js ${
          process.versions.node
        }.${typeScriptHint}${EOL}${loadError}`,
      );
    }
    // A new enough compiler failed to load for some other reason.
    throw new Error(
      version !== undefined && isTypeScript71OrLater(version)
        ? loadError
        : `ts-loader needs TypeScript 7.1 or later; "${compilerPackage}" ${
            version === undefined
              ? 'could not be loaded'
              : `is version ${version}`
          }. For earlier versions of TypeScript, use ts-loader 9.${
            EOL
          }${loadError}`,
    );
  }
}

/** `undefined` if it isn't installed, or its `exports` hide package.json. */
function getCompilerVersion(compilerPackage: string): string | undefined {
  try {
    return (require(`${compilerPackage}/package.json`) as { version?: string })
      .version;
  } catch {
    return undefined;
  }
}

function isTypeScript71OrLater(version: string): boolean {
  const [major, minor] = version.split('.').map(Number);
  return major > 7 || (major === 7 && minor >= 1);
}
