import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { analyze, isIgnoredPath, MAX_TEXT_BYTES, shouldReadText, type ProjectFile, type Report } from './analyzer.ts';

export const MAX_ZIP_BYTES = 100 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 5000;
export const MAX_ZIP_SCAN_BYTES = 50 * 1024 * 1024;

function stripSharedRoot(files: ProjectFile[]): ProjectFile[] {
  if (!files.length) return files;
  const firstParts = files[0].path.split('/');
  if (firstParts.length < 2) return files;
  const root = firstParts[0];
  if (!files.every((file) => file.path.startsWith(`${root}/`))) return files;
  const hasRootMarker = files.some((file) => {
    const relativePath = file.path.slice(root.length + 1);
    return !relativePath.includes('/') && /^(readme(?:\.\w+)?|package\.json|\.gitignore|license(?:\.\w+)?|copying(?:\.\w+)?|tsconfig\.json|\.env(?:\..*)?)$/i.test(relativePath);
  });
  if (!hasRootMarker) return files;
  return files.map((file) => ({ ...file, path: file.path.slice(root.length + 1) }));
}

export async function readProjectZip(file: Blob): Promise<ProjectFile[]> {
  if (file.size > MAX_ZIP_BYTES) {
    throw new Error('ZIP is larger than 100 MB. Select the project folder instead.');
  }

  const reader = new ZipReader(new BlobReader(file), {
    strictness: 'strict',
    filenameValidation: 'strict',
    checkOverlappingEntry: true,
    checkCrc32: true,
    useWebWorkers: false,
  });

  try {
    const entries = [];
    for await (const entry of reader.getEntriesGenerator()) {
      entries.push(entry);
      if (entries.length > MAX_ZIP_ENTRIES) {
        throw new Error('ZIP contains more than 5,000 entries. The archive was not scanned.');
      }
    }

    let declaredScanBytes = 0;
    for (const entry of entries) {
      if (entry.directory) continue;
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) {
        throw new Error('ZIP contains an invalid file size. The archive was not scanned.');
      }
      const path = entry.filename.replace(/\\/g, '/');
      if (!entry.symlink && !isIgnoredPath(path) && shouldReadText(path, entry.uncompressedSize) && entry.uncompressedSize <= MAX_TEXT_BYTES) {
        declaredScanBytes += entry.uncompressedSize;
        if (declaredScanBytes > MAX_ZIP_SCAN_BYTES) {
          throw new Error('ZIP contains more than 50 MB of scannable text. The archive was not scanned.');
        }
      }
      if (entry.encrypted) {
        throw new Error('Password-protected ZIP files are not supported. The archive was not scanned.');
      }
    }

    const files: ProjectFile[] = [];
    let actualScanBytes = 0;
    for (const entry of entries) {
      if (entry.directory) continue;
      const path = entry.filename.replace(/\\/g, '/');
      const projectFile: ProjectFile = { path, size: entry.uncompressedSize };
      if (entry.symlink || isIgnoredPath(path) || !shouldReadText(path, entry.uncompressedSize) || entry.uncompressedSize > MAX_TEXT_BYTES) {
        files.push(projectFile);
        continue;
      }

      let actualEntryBytes = 0;
      let entryTooLarge = false;
      let archiveTooLarge = false;
      const chunks: Uint8Array[] = [];
      const writer = new WritableStream<Uint8Array>({
        write(chunk) {
          const nextEntryBytes = actualEntryBytes + chunk.byteLength;
          if (nextEntryBytes > MAX_TEXT_BYTES) {
            entryTooLarge = true;
            throw new Error('ZIP entry exceeds text scan limit');
          }
          if (actualScanBytes + nextEntryBytes > MAX_ZIP_SCAN_BYTES) {
            archiveTooLarge = true;
            throw new Error('ZIP exceeds aggregate text scan limit');
          }
          actualEntryBytes = nextEntryBytes;
          chunks.push(chunk.slice());
        },
      });

      try {
        await entry.getData(writer, { strictness: 'strict', checkCrc32: true, checkOverlappingEntry: true, useWebWorkers: false });
      } catch {
        if (archiveTooLarge) {
          throw new Error('ZIP expands beyond the 50 MB scan limit. The archive was not scanned.');
        }
        if (!entryTooLarge) {
          throw new Error('A ZIP entry could not be safely read. The archive was not scanned.');
        }
      }

      if (entryTooLarge) {
        files.push({ ...projectFile, size: MAX_TEXT_BYTES + 1 });
        continue;
      }

      actualScanBytes += actualEntryBytes;
      const bytes = new Uint8Array(actualEntryBytes);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      projectFile.content = new TextDecoder().decode(bytes);
      files.push(projectFile);
    }

    return stripSharedRoot(files);
  } finally {
    await reader.close();
  }
}

export async function analyzeProjectZip(file: Blob): Promise<Report> {
  return analyze(await readProjectZip(file));
}