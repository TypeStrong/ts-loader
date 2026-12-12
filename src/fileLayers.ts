import type { FileLayer, FileLayerRecord, FileLayers, FilePath } from './types';

export function createFileLayers(): FileLayers {
  return { records: new Map(), owed: new Set() };
}

/** The layer the API has for the file, or is owed. */
export function getFileLayer(
  { records }: FileLayers,
  layerKey: FilePath,
): FileLayer | undefined {
  const record = records.get(layerKey);
  return record?.status === 'layered' ? record.layer : undefined;
}

export function hasFileLayer(
  fileLayers: FileLayers,
  layerKey: FilePath,
): boolean {
  return getFileLayer(fileLayers, layerKey) !== undefined;
}

/** In the order the files were layered. */
export function* getFileLayers({
  records,
}: FileLayers): IterableIterator<[FilePath, FileLayer]> {
  for (const [layerKey, record] of records) {
    if (record.status === 'layered') {
      yield [layerKey, record.layer];
    }
  }
}

export function getRemovedFileLayer(
  { records }: FileLayers,
  layerKey: FilePath,
): FileLayer | undefined {
  const record = records.get(layerKey);
  return record?.status === 'removed' ? record.layer : undefined;
}

export function* getRemovedFileLayers({
  records,
}: FileLayers): IterableIterator<FileLayer> {
  for (const record of records.values()) {
    if (record.status === 'removed') {
      yield record.layer;
    }
  }
}

export function wasEverLayered(
  { records }: FileLayers,
  layerKey: FilePath,
): boolean {
  return records.has(layerKey);
}

export function isSeenOnDisk(
  { records }: FileLayers,
  layerKey: FilePath,
): boolean {
  const record = records.get(layerKey);
  return record?.status === 'layered' && record.seenOnDisk;
}

export function forgetSeenOnDisk({ records }: FileLayers, layerKey?: FilePath) {
  for (const record of layerKey === undefined
    ? records.values()
    : [records.get(layerKey)]) {
    if (record?.status === 'layered') {
      record.seenOnDisk = false;
    }
  }
}

export function isOwedHiding(
  { records }: FileLayers,
  layerKey: FilePath,
): boolean {
  const record = records.get(layerKey);
  return (
    record !== undefined &&
    record.status !== 'layered' &&
    record.pathToHide !== undefined
  );
}

export function hasNamesOwedHiding({ records, owed }: FileLayers): boolean {
  for (const layerKey of owed) {
    if (owedKind(records.get(layerKey)) === 'hiding') {
      return true;
    }
  }
  return false;
}

/**
 * `send` is false where the API already has the layer's text for the file; a
 * layer that was owed stays owed.
 */
export function setFileLayer(
  fileLayers: FileLayers,
  layerKey: FilePath,
  layer: FileLayer,
  send: boolean,
  seenOnDisk: boolean,
) {
  const previous = fileLayers.records.get(layerKey);
  setRecord(fileLayers, layerKey, {
    status: 'layered',
    layer,
    unsent: send || (previous?.status === 'layered' && previous.unsent),
    seenOnDisk,
  });
}

/**
 * `pathToHide` is the name to hide from the API, which keeps a layer whatever
 * it is told of the file.
 */
export function removeFileLayer(
  fileLayers: FileLayers,
  layerKey: FilePath,
  pathToHide?: string,
  keepForReturn = false,
) {
  const previous = fileLayers.records.get(layerKey);
  if (previous?.status !== 'layered') {
    return;
  }
  setRecord(
    fileLayers,
    layerKey,
    keepForReturn
      ? { status: 'removed', layer: previous.layer, pathToHide }
      : { status: 'forgotten', pathToHide },
  );
}

interface OwedToSnapshot {
  layers: FileLayer[];
  pathsToHide: string[];
}

/** Nothing is marked as sent. */
export function getOwedToSnapshot(
  { records, owed }: FileLayers,
  withPathsToHide: boolean,
): OwedToSnapshot {
  const layers: FileLayer[] = [];
  const pathsToHide: string[] = [];
  for (const layerKey of owed) {
    const record = records.get(layerKey)!;
    if (record.status === 'layered') {
      layers.push(record.layer);
    } else if (withPathsToHide && record.pathToHide !== undefined) {
      pathsToHide.push(record.pathToHide);
    }
  }
  return { layers, pathsToHide };
}

export function markSentToSnapshot(
  { records, owed }: FileLayers,
  withPathsToHide: boolean,
) {
  for (const layerKey of owed) {
    const record = records.get(layerKey)!;
    if (record.status === 'layered') {
      record.unsent = false;
    } else if (withPathsToHide) {
      record.pathToHide = undefined;
    }
    if (owedKind(record) === undefined) {
      owed.delete(layerKey);
    }
  }
}

/**
 * For a process that replaces this one, which has none of the layers this one
 * was sent and reads every other file from disk.
 */
export function carryToNewProcess(fileLayers: FileLayers): FileLayers {
  const carried = createFileLayers();
  for (const [layerKey, record] of fileLayers.records) {
    if (
      record.status === 'layered' &&
      (record.layer.differsFromDisk || record.unsent)
    ) {
      setFileLayer(carried, layerKey, record.layer, true, false);
    }
  }
  return carried;
}

function owedKind(
  record: FileLayerRecord | undefined,
): 'layer' | 'hiding' | undefined {
  if (record === undefined) {
    return undefined;
  }
  if (record.status === 'layered') {
    return record.unsent ? 'layer' : undefined;
  }
  return record.pathToHide === undefined ? undefined : 'hiding';
}

/**
 * The one place a record is replaced, so that `owed` and the order of the
 * records follow: a file that gets a layer where it had none goes last, and so
 * does one that comes to owe something else than before.
 */
function setRecord(
  { records, owed }: FileLayers,
  layerKey: FilePath,
  record: FileLayerRecord,
) {
  const previous = records.get(layerKey);
  if (record.status === 'layered' && previous?.status !== 'layered') {
    records.delete(layerKey);
  }
  records.set(layerKey, record);
  const kind = owedKind(record);
  if (kind !== owedKind(previous)) {
    owed.delete(layerKey);
    if (kind !== undefined) {
      owed.add(layerKey);
    }
  }
}
