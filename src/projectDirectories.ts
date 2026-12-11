import * as fs from 'fs';
import * as path from 'path';

import type { TypeScriptInstance } from './types';

/**
 * Whether a file may have been created since the last call: creating one
 * changes its directory's modified time, and a stat per directory is cheaper
 * than parsing the config to look for new files.
 *
 * Every directory under the config file's is watched, since `include` can
 * match one that holds no project file yet. Where that can't cover every
 * place a file could appear, this always answers yes.
 */
export function haveProjectDirectoriesChanged(
  typeScriptInstance: TypeScriptInstance,
  projectFileNames: readonly string[] | undefined,
): boolean {
  if (!projectFileNames) {
    return true;
  }
  const configDirectory = path.dirname(typeScriptInstance.configFilePath);
  let directories = typeScriptInstance.projectDirectories;
  if (directories?.fileNames !== projectFileNames) {
    // The first check, or files came or went: decide again whether the
    // config's directory covers the project.
    const covered = isCoveredByDirectory(configDirectory, projectFileNames);
    // webpack's output directory gains files on rebuilds, which would mean a
    // parse each time; it's left out unless the project has files in it.
    const { outputPath } = typeScriptInstance;
    const skippedDirectory =
      outputPath !== undefined &&
      !projectFileNames.some(fileName => isInDirectory(outputPath, fileName))
        ? outputPath
        : undefined;
    const unwatchable = directories?.unwatchable ?? false;
    const keptTimes =
      covered &&
      !unwatchable &&
      directories?.skippedDirectory === skippedDirectory
        ? directories?.modifiedTimes
        : undefined;
    directories = {
      fileNames: projectFileNames,
      modifiedTimes: keptTimes,
      skippedDirectory,
      unwatchable,
    };
    typeScriptInstance.projectDirectories = directories;
    if (keptTimes === undefined) {
      if (covered && !unwatchable) {
        const walkedTimes = new Map<string, number>();
        if (addDirectoryTree(configDirectory, walkedTimes, skippedDirectory)) {
          directories.modifiedTimes = walkedTimes;
        } else {
          directories.unwatchable = true;
        }
      }
      return true;
    }
  }
  const { modifiedTimes } = directories;
  if (modifiedTimes === undefined) {
    return true;
  }
  let changed = false;
  // Directories added along the way are visited too, and are up to date.
  for (const [directory, previousModifiedTime] of modifiedTimes) {
    const modifiedTime = getModifiedTime(directory);
    if (modifiedTime === previousModifiedTime) {
      continue;
    }
    changed = true;
    // A new directory always changes its parent's time, so listing the
    // changed ones again keeps the tree complete.
    if (modifiedTime === -1) {
      modifiedTimes.delete(directory);
    } else if (
      !addDirectoryTree(directory, modifiedTimes, directories.skippedDirectory)
    ) {
      directories.modifiedTimes = undefined;
      directories.unwatchable = true;
      return true;
    }
  }
  return changed;
}

/** Beyond this many directories a stat of each is no longer a clear win. */
const maxWatchedDirectories = 5000;

/**
 * Whether every place a new project file could appear is in the tree that
 * addDirectoryTree walks from `directory`.
 */
function isCoveredByDirectory(
  directory: string,
  projectFileNames: readonly string[],
): boolean {
  return projectFileNames.every(
    fileName =>
      isInDirectory(directory, fileName) &&
      !path
        .relative(directory, path.resolve(fileName))
        .split(path.sep)
        .some(isSkippedDirectoryName),
  );
}

export function isInDirectory(directory: string, fileName: string): boolean {
  const relativePath = path.relative(directory, path.resolve(fileName));
  return (
    relativePath !== '..' &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
}

function isSkippedDirectoryName(name: string): boolean {
  return name === 'node_modules' || name === '.git';
}

/**
 * Records the modified time of `directory` and of every directory under it
 * that isn't recorded yet, leaving out `skippedDirectory`. Returns false if
 * the tree can't be watched: it is too large, or holds a link to a directory,
 * whose contents this won't see. The caller doesn't try again after that: a
 * walk that fails is a walk of most of the tree.
 */
function addDirectoryTree(
  directory: string,
  modifiedTimes: Map<string, number>,
  skippedDirectory: string | undefined,
): boolean {
  modifiedTimes.set(directory, getModifiedTime(directory));
  if (modifiedTimes.size > maxWatchedDirectories) {
    return false;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    // gone since it was listed; its parent's time has changed too
    return true;
  }
  for (const entry of entries) {
    const child = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      if (isDirectory(child)) {
        return false;
      }
    } else if (
      entry.isDirectory() &&
      !isSkippedDirectoryName(entry.name) &&
      !modifiedTimes.has(child) &&
      (skippedDirectory === undefined ||
        path.relative(skippedDirectory, child) !== '') &&
      !addDirectoryTree(child, modifiedTimes, skippedDirectory)
    ) {
      return false;
    }
  }
  return true;
}

function isDirectory(fileName: string): boolean {
  try {
    return fs.statSync(fileName).isDirectory();
  } catch {
    return false;
  }
}

/** -1 for a directory that is gone. */
function getModifiedTime(directory: string): number {
  try {
    return fs.statSync(directory).mtimeMs;
  } catch {
    return -1;
  }
}
