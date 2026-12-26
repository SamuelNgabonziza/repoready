import { isDependencyPath, isIgnoredPath, MAX_TEXT_BYTES, MAX_TOTAL_TEXT_BYTES, shouldReadText, type ProjectFile } from './analyzer.ts';
import type { ScanProgress } from './zip-import.ts';

export const MAX_FOLDER_FILES = 20_000;

export interface FolderFileHandleLike {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(options?: { keepExistingData?: boolean }): Promise<FileSystemWritableFileStream>;
}

export interface FolderDirectoryHandleLike {
  kind: 'directory';
  name: string;
  entries(): AsyncIterableIterator<[string, FolderFileHandleLike | FolderDirectoryHandleLike]>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FolderFileHandleLike>;
  queryPermission?(descriptor: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(descriptor: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
}

export interface FolderScanInput {
  path: string;
  file?: File;
  handle?: FolderFileHandleLike;
  error?: boolean;
}

export interface FolderScanOptions {
  deepDependencies?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ScanProgress) => void;
}

export interface FolderScanResult {
  files: ProjectFile[];
  handles: Map<string, FolderFileHandleLike>;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Scan cancelled.', 'AbortError');
}

export function isProbablyText(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  if (sample.includes(0)) return false;
  let controlBytes = 0;
  for (const byte of sample) {
    if ((byte < 9 || (byte > 13 && byte < 32)) && byte !== 0) controlBytes++;
  }
  return sample.length === 0 || controlBytes / sample.length < 0.1;
}

export async function discoverFolderFiles(
  root: FolderDirectoryHandleLike,
  signal?: AbortSignal,
  onDiscovered?: (count: number, currentPath: string) => void,
): Promise<FolderScanInput[]> {
  const output: FolderScanInput[] = [];
  const visit = async (directory: FolderDirectoryHandleLike, prefix: string): Promise<void> => {
    for await (const [name, handle] of directory.entries()) {
      throwIfAborted(signal);
      const path = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === 'directory') {
        await visit(handle, path);
      } else {
        if (output.length >= MAX_FOLDER_FILES) throw new Error('Folder has more than 20,000 files. No partial scan was produced.');
        try {
          const file = await handle.getFile();
          output.push({ path, file, handle });
        } catch {
          output.push({ path, handle, error: true });
        }
        onDiscovered?.(output.length, path);
      }
    }
  };
  await visit(root, '');
  return output;
}

export async function scanFolderFiles(input: FolderScanInput[], options: FolderScanOptions = {}): Promise<FolderScanResult> {
  if (input.length > MAX_FOLDER_FILES) throw new Error('Folder has more than 20,000 files. No partial scan was produced.');
  const totalBytes = Math.min(MAX_TOTAL_TEXT_BYTES, input.reduce((total, item) => {
    if (!item.file || item.error || isIgnoredPath(item.path) && !(options.deepDependencies && isDependencyPath(item.path))) return total;
    if (!shouldReadText(item.path, item.file.size)) return total;
    return total + Math.min(item.file.size, MAX_TEXT_BYTES);
  }, 0));
  let scannedBytes = 0;
  let processedBytes = 0;
  const files: ProjectFile[] = [];
  const handles = new Map<string, FolderFileHandleLike>();

  for (let index = 0; index < input.length; index++) {
    throwIfAborted(options.signal);
    const item = input[index];
    const file = item.file;
    if (item.handle) handles.set(item.path, item.handle);
    if (item.error || !file) {
      files.push({ path: item.path, size: 0, scanState: 'unreadable', exclusionReason: 'Browser could not access file metadata.' });
    } else if (isIgnoredPath(item.path) && !(options.deepDependencies && isDependencyPath(item.path))) {
      const dependency = isDependencyPath(item.path);
      files.push({ path: item.path, size: file.size, scanState: 'metadata-only', exclusionReason: dependency
        ? 'Dependency directory excluded. Enable deep dependency scan to inspect supported text files.'
        : 'Generated, cache, or version-control directory excluded.' });
    } else if (isIgnoredPath(item.path)) {
      files.push({ path: item.path, size: file.size, scanState: 'metadata-only', exclusionReason: 'Generated, cache, or version-control directory is never deep-scanned.' });
    } else if (!shouldReadText(item.path, file.size)) {
      files.push({ path: item.path, size: file.size, scanState: 'metadata-only', exclusionReason: 'Unsupported file type; metadata only.' });
    } else if (file.size > MAX_TEXT_BYTES) {
      files.push({ path: item.path, size: file.size, scanState: 'metadata-only', exclusionReason: 'Per-file text limit is 8 MiB.' });
    } else if (scannedBytes + file.size > MAX_TOTAL_TEXT_BYTES) {
      files.push({ path: item.path, size: file.size, scanState: 'metadata-only', exclusionReason: 'Aggregate text scan limit of 50 MiB reached.' });
    } else {
      try {
        const reader = file.stream().getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            throwIfAborted(options.signal);
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_TEXT_BYTES || scannedBytes + size > MAX_TOTAL_TEXT_BYTES) throw new Error('Text scan limit reached during read.');
            chunks.push(value.slice());
            processedBytes += value.byteLength;
            options.onProgress?.({ phase: 'reading', currentFile: item.path, processedFiles: index, totalFiles: input.length, processedBytes, totalBytes });
          }
        } catch (error) {
          await reader.cancel(error).catch(() => undefined);
          throw error;
        } finally {
          reader.releaseLock();
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        if (!isProbablyText(bytes)) {
          files.push({ path: item.path, size: file.size, scanState: 'metadata-only', exclusionReason: 'Binary content detected; metadata only.' });
        } else {
          files.push({ path: item.path, size: file.size, content: new TextDecoder().decode(bytes), scanState: 'scanned' });
          scannedBytes += size;
        }
      } catch (error) {
        if (options.signal?.aborted) throw error;
        files.push({ path: item.path, size: file.size, scanState: 'unreadable', exclusionReason: 'Browser could not read file content.' });
      }
    }
    options.onProgress?.({ phase: 'reading', currentFile: item.path, processedFiles: index + 1, totalFiles: input.length, processedBytes, totalBytes });
  }

  return { files, handles };
}

export async function writeFolderTextFile(handle: FolderFileHandleLike, expectedFile: File | undefined, content: string): Promise<void> {
  const currentFile = await handle.getFile();
  if (expectedFile && (currentFile.size !== expectedFile.size || currentFile.lastModified !== expectedFile.lastModified)) {
    throw new Error('The file changed after this scan. Rescan before applying this fix.');
  }
  if (!expectedFile && currentFile.size > 0) throw new Error('The file already exists. Rescan before applying this fix.');
  const writable = await handle.createWritable({ keepExistingData: false });
  try {
    await writable.write(content);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}
