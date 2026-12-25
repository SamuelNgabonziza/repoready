import { appendFile, readFile, readdir, stat } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { analyze, IGNORED_DIRS, isIgnoredPath, shouldReadText, toMarkdown, type ProjectFile } from '../src/lib/analyzer.ts';

const MAX_FILES = 20_000;
const MAX_TEXT_BYTES = 100 * 1024 * 1024;
const workspace = process.env.GITHUB_WORKSPACE ?? process.cwd();
const files: ProjectFile[] = [];
const ignoredDirectories = new Set<string>();
let textBytes = 0;

async function collect(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    const absolutePath = join(directory, entry.name);
    const filePath = relative(workspace, absolutePath).split(sep).join('/');
    if (entry.isSymbolicLink()) continue;

    if (entry.isDirectory()) {
      if (IGNORED_DIRS.includes(entry.name)) {
        ignoredDirectories.add(filePath);
        continue;
      }
      await collect(absolutePath);
      continue;
    }
    if (!entry.isFile()) continue;
    if (files.length >= MAX_FILES) throw new Error('Repository exceeds the 20,000-file scan limit. No partial report was produced.');

    const size = (await stat(absolutePath)).size;
    const projectFile: ProjectFile = { path: filePath, size };
    if (!isIgnoredPath(filePath) && shouldReadText(filePath, size)) {
      textBytes += size;
      if (textBytes > MAX_TEXT_BYTES) throw new Error('Repository exceeds the 100 MB text scan limit. No partial report was produced.');
      projectFile.content = await readFile(absolutePath, 'utf8');
    }
    files.push(projectFile);
  }
}

async function main(): Promise<void> {
  await collect(workspace);
  const report = analyze(files);
  const summary = [
    toMarkdown(report, basename(workspace)),
    '',
    '## Coverage',
    '',
    `- Ignored directories excluded: ${ignoredDirectories.size}`,
    `- Oversized files skipped: ${report.skippedLarge}`,
    `- Binary or unsupported files skipped: ${report.skippedBinary}`,
    '- Secret values are never written to the workflow summary.',
  ].join('\n');

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) await appendFile(summaryPath, `${summary}\n`, 'utf8');
  else console.log(summary);

  const blockers = report.findings.filter((finding) => finding.severity === 'critical' || finding.severity === 'high');
  if (blockers.length) {
    console.error(`RepoReady found ${blockers.length} critical/high finding(s). Details are in the redacted summary.`);
    process.exitCode = 1;
  } else {
    console.log(`RepoReady check passed: ${report.findings.length} low/medium finding(s), no critical/high findings.`);
  }
}

main().catch(() => {
  console.error('RepoReady could not complete the repository scan. No partial result was reported.');
  process.exitCode = 1;
});