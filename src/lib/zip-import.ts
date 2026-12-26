import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter, type Entry, type EntryMetaData } from '@zip.js/zip.js';
import { analyze, isDependencyPath, isIgnoredPath, MAX_TEXT_BYTES, MAX_TOTAL_TEXT_BYTES, shouldReadText, type ProjectFile, type Report } from './analyzer.ts';

export const MAX_ZIP_BYTES = 100 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 5000;
export const MAX_ZIP_SCAN_BYTES = MAX_TOTAL_TEXT_BYTES;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 500 * 1024 * 1024;

export interface ScanProgress {
  phase: 'discovering' | 'reading' | 'analyzing' | 'complete';
  currentFile: string;
  processedFiles: number;
  totalFiles: number;
  processedBytes: number;
  totalBytes: number;
}

export interface ZipScanOptions {
  deepDependencies?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ScanProgress) => void;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Scan cancelled.', 'AbortError');
}

function isProbablyText(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  if (sample.includes(0)) return false;
  let controlBytes = 0;
  for (const byte of sample) {
    if ((byte < 9 || (byte > 13 && byte < 32)) && byte !== 0) controlBytes++;
  }
  return sample.length === 0 || controlBytes / sample.length < 0.1;
}

function getSharedRoot(files: ProjectFile[]): string | null {
  if (!files.length) return null;
  const firstParts = files[0].path.split('/');
  if (firstParts.length < 2) return null;
  const root = firstParts[0];
  if (!files.every((file) => file.path.startsWith(`${root}/`))) return null;
  const hasRootMarker = files.some((file) => {
    const relativePath = file.path.slice(root.length + 1);
    return !relativePath.includes('/') && /^(readme(?:\.\w+)?|package\.json|\.gitignore|license(?:\.\w+)?|copying(?:\.\w+)?|tsconfig\.json|\.env(?:\..*)?)$/i.test(relativePath);
  });
  return hasRootMarker ? root : null;
}

function stripSharedRoot(files: ProjectFile[]): ProjectFile[] {
  const root = getSharedRoot(files);
  return root ? files.map((file) => ({ ...file, path: file.path.slice(root.length + 1) })) : files;
}

function metadataOnly(file: ProjectFile, reason: string): ProjectFile {
  return { ...file, scanState: 'metadata-only', exclusionReason: reason };
}

function sharedZipOptions(entry: EntryMetaData) {
  return {
    lastModDate: entry.lastModDate,
    comment: entry.comment,
    executable: entry.executable,
    externalFileAttributes: entry.externalFileAttributes,
    unixMode: entry.unixMode,
    versionMadeBy: entry.versionMadeBy,
  };
}

export async function readProjectZip(file: Blob, options: ZipScanOptions = {}): Promise<ProjectFile[]> {
  if (file.size > MAX_ZIP_BYTES) throw new Error('ZIP is larger than 100 MB. Select the project folder instead.');

  const reader = new ZipReader(new BlobReader(file), {
    strictness: 'strict',
    filenameValidation: 'strict',
    checkOverlappingEntry: true,
    checkCrc32: true,
    useWebWorkers: false,
  });

  try {
    const entries: Entry[] = [];
    for await (const entry of reader.getEntriesGenerator()) {
      throwIfAborted(options.signal);
      entries.push(entry);
      if (entries.length > MAX_ZIP_ENTRIES) throw new Error('ZIP contains more than 5,000 entries. The archive was not scanned.');
    }

    let declaredUncompressedBytes = 0;
    for (const entry of entries) {
      if (entry.directory) continue;
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) {
        throw new Error('ZIP contains an invalid file size. The archive was not scanned.');
      }
      declaredUncompressedBytes += entry.uncompressedSize;
      if (declaredUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error('ZIP expands beyond the 500 MB inventory safety limit. The archive was not scanned.');
      }
    }

    const allFileEntries = entries.filter((entry) => !entry.directory);
    const inventory: ProjectFile[] = [];
    let actualScanBytes = 0;
    let processedBytes = 0;
    let processedFiles = 0;
    const totalBytes = Math.min(MAX_ZIP_SCAN_BYTES, allFileEntries.reduce((total, entry) => {
      const path = entry.filename.replace(/\\/g, '/');
      const dependencyExcluded = isIgnoredPath(path) && !(options.deepDependencies && isDependencyPath(path));
      return total + (!dependencyExcluded && !entry.symlink && !entry.encrypted && shouldReadText(path, entry.uncompressedSize)
        ? entry.uncompressedSize
        : 0);
    }, 0));

    for (const entry of allFileEntries) {
      throwIfAborted(options.signal);
      const path = entry.filename.replace(/\\/g, '/');
      const projectFile: ProjectFile = { path, size: entry.uncompressedSize };
      const dependencyExcluded = isIgnoredPath(path) && !(options.deepDependencies && isDependencyPath(path));

      if (entry.symlink) inventory.push(metadataOnly(projectFile, 'Symbolic link not followed.'));
      else if (entry.encrypted) inventory.push({ ...projectFile, scanState: 'unreadable', exclusionReason: 'Encrypted ZIP entry cannot be read without its password.' });
      else if (dependencyExcluded) inventory.push(metadataOnly(projectFile, 'Dependency/generated directory excluded. Enable deep dependency scan for dependency text.'));
      else if (isIgnoredPath(path)) inventory.push(metadataOnly(projectFile, 'Generated or cache directory excluded.'));
      else if (!shouldReadText(path, entry.uncompressedSize)) inventory.push(metadataOnly(projectFile, 'Unsupported file type; metadata only.'));
      else if (entry.uncompressedSize > MAX_TEXT_BYTES) inventory.push(metadataOnly(projectFile, 'Per-file text limit is 8 MiB.'));
      else if (actualScanBytes + entry.uncompressedSize > MAX_ZIP_SCAN_BYTES) inventory.push(metadataOnly(projectFile, 'Aggregate text scan limit of 50 MiB reached.'));
      else {
        let actualEntryBytes = 0;
        let entryTooLarge = false;
        const chunks: Uint8Array[] = [];
        const writer = new WritableStream<Uint8Array>({
          write(chunk) {
            throwIfAborted(options.signal);
            const nextEntryBytes = actualEntryBytes + chunk.byteLength;
            if (nextEntryBytes > MAX_TEXT_BYTES || actualScanBytes + nextEntryBytes > MAX_ZIP_SCAN_BYTES) {
              entryTooLarge = true;
              throw new Error('ZIP text scan limit reached');
            }
            actualEntryBytes = nextEntryBytes;
            processedBytes += chunk.byteLength;
            chunks.push(chunk.slice());
            options.onProgress?.({ phase: 'reading', currentFile: path, processedFiles, totalFiles: allFileEntries.length, processedBytes, totalBytes });
          },
        });

        try {
          await entry.getData(writer, { strictness: 'strict', checkCrc32: true, checkOverlappingEntry: true, useWebWorkers: false, signal: options.signal });
        } catch (error) {
          if (options.signal?.aborted) throw error;
          if (entryTooLarge) {
            inventory.push(metadataOnly(projectFile, 'Actual decompressed size exceeded a safe text scan limit.'));
            processedFiles++;
            continue;
          }
          inventory.push({ ...projectFile, scanState: 'unreadable', exclusionReason: 'ZIP entry failed validation or could not be decompressed.' });
          processedFiles++;
          continue;
        }

        actualScanBytes += actualEntryBytes;
        const bytes = new Uint8Array(actualEntryBytes);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        if (!isProbablyText(bytes)) inventory.push(metadataOnly(projectFile, 'Binary content detected; metadata only.'));
        else inventory.push({ ...projectFile, content: new TextDecoder().decode(bytes), scanState: 'scanned' });
      }

      processedFiles++;
      options.onProgress?.({ phase: 'reading', currentFile: path, processedFiles, totalFiles: allFileEntries.length, processedBytes, totalBytes });
    }

    return stripSharedRoot(inventory);
  } finally {
    await reader.close();
  }
}

export async function createZipWithTextChanges(file: Blob, changes: Map<string, string>, signal?: AbortSignal): Promise<Blob> {
  if (file.size > MAX_ZIP_BYTES) throw new Error('ZIP is larger than 100 MB. The archive cannot be edited safely.');
  const reader = new ZipReader(new BlobReader(file), {
    strictness: 'strict', filenameValidation: 'strict', checkOverlappingEntry: true, checkCrc32: true, useWebWorkers: false,
  });
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });

  try {
    const entries = await reader.getEntries();
    if (entries.length > MAX_ZIP_ENTRIES) throw new Error('ZIP contains more than 5,000 entries. It cannot be edited safely.');
    const fileEntries = entries.filter((entry) => !entry.directory);
    let totalSize = 0;
    for (const entry of fileEntries) {
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) throw new Error('ZIP contains an invalid file size.');
      totalSize += entry.uncompressedSize;
      if (totalSize > MAX_ZIP_UNCOMPRESSED_BYTES) throw new Error('ZIP expands beyond the 500 MB safety limit.');
      if (entry.encrypted) throw new Error('Encrypted ZIP entries cannot be preserved in a corrected archive.');
    }

    const originalInventory = fileEntries.map((entry) => ({ path: entry.filename.replace(/\\/g, '/'), size: entry.uncompressedSize }));
    const sharedRoot = getSharedRoot(originalInventory);
    const translatedChanges = new Map<string, string>();
    for (const [path, content] of changes) translatedChanges.set(sharedRoot ? `${sharedRoot}/${path}` : path, content);
    const pending = new Set(translatedChanges.keys());

    for (const entry of entries) {
      throwIfAborted(signal);
      const path = entry.filename.replace(/\\/g, '/');
      const replacement = translatedChanges.get(path);
      if (replacement !== undefined) {
        await writer.add(entry.filename, new TextReader(replacement), { ...sharedZipOptions(entry), directory: false, signal });
        pending.delete(path);
      } else if (entry.directory) {
        await writer.add(entry.filename, null, { ...sharedZipOptions(entry), directory: true, signal });
      } else {
        const stream = new TransformStream<Uint8Array>();
        const readTask = entry.getData(stream.writable, { strictness: 'strict', checkCrc32: true, checkOverlappingEntry: true, useWebWorkers: false, signal });
        await writer.add(entry.filename, stream.readable, { ...sharedZipOptions(entry), signal });
        await readTask;
      }
    }

    for (const [path, content] of translatedChanges) {
      if (pending.has(path)) await writer.add(path, new TextReader(content), { signal });
    }

    return await writer.close();
  } finally {
    await reader.close();
  }
}

export async function analyzeProjectZip(file: Blob, options: ZipScanOptions = {}): Promise<Report> {
  options.onProgress?.({ phase: 'discovering', currentFile: '', processedFiles: 0, totalFiles: 0, processedBytes: 0, totalBytes: 0 });
  const files = await readProjectZip(file, options);
  options.onProgress?.({ phase: 'analyzing', currentFile: 'Analyzing file contents', processedFiles: files.length, totalFiles: files.length, processedBytes: 0, totalBytes: 0 });
  throwIfAborted(options.signal);
  return analyze(files, { deepDependencies: options.deepDependencies });
}