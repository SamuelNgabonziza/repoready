import assert from 'node:assert/strict';
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { analyze, matchSecret, shouldReadText, toMarkdown } from '../src/lib/analyzer.ts';
import { evaluateRelease, renderReleaseMarkdown } from '../src/lib/release-guard.ts';
import { createZipWithTextChanges, readProjectZip } from '../src/lib/zip-import.ts';
import { scanFolderFiles } from '../src/lib/folder-scan.ts';
import { buildSample, buildCleanSample } from '../src/lib/sample.ts';

const ids = (files: Parameters<typeof analyze>[0]) => analyze(files).findings.map((f) => f.id);

// sample project triggers the expected checks
const sample = analyze(buildSample());
const sampleIds = sample.findings.map((f) => f.id);
for (const id of ['env-file', 'key-file', 'secret-aws', 'no-readme', 'no-gitignore', 'pkg-build-package.json']) {
  assert.ok(sampleIds.includes(id), `sample should report ${id}`);
}
assert.equal(sample.skippedDeps, 1, 'node_modules is ignored');
assert.equal(sample.skippedLarge, 1, 'oversized file is skipped');
assert.ok(!sample.findings.some((f) => f.locations.some((l) => l.path.startsWith('node_modules'))));

// secret values never appear in the exported checklist
const md = toMarkdown(sample, 'demo');
assert.ok(!md.includes('hunter2'), 'no password in export');
assert.ok(!md.includes('AKIA'), 'no key in export');
assert.ok(md.includes('not a complete security audit'));

// placeholders and env references are not flagged
assert.equal(matchSecret('const key = process.env.API_KEY'), null);
assert.equal(matchSecret('API_KEY=your_api_key_here'), null);
const positiveLine = ['pass', 'word = "s3cretValue99"'].join('');
assert.ok(matchSecret(positiveLine));

// a clean project has no critical/high findings
const clean = ids([
  { path: 'README.md', size: 5, content: '# hi' },
  { path: '.gitignore', size: 20, content: 'node_modules/\n.env\n.env.*\n' },
  { path: 'package.json', size: 50, content: '{"name":"a","scripts":{"build":"x","dev":"y"},"dependencies":{"a":"1"}}' },
  { path: 'package-lock.json', size: 2, content: '{}' },
]);
assert.ok(!clean.includes('no-readme') && !clean.includes('no-gitignore') && !clean.includes('gitignore-env'));

// invalid package.json
assert.ok(ids([{ path: 'package.json', size: 3, content: '{,}' }]).some((i) => i.startsWith('pkg-invalid')));

// clean sample: no findings at all
assert.deepEqual(analyze(buildCleanSample()).findings.map((f) => f.id), [], 'clean sample has no findings');

// false positives
for (const line of [
  'const apiKey = getKey();',
  'password: string;',
  'token = process.env.TOKEN',
  'SECRET=${SECRET}',
  'api_key = "<your key>"',
  'const tokenizer = new Tokenizer();',
]) assert.equal(matchSecret(line), null, `no false positive: ${line}`);

// true positives
const awsTestValue = 'AKIA' + 'IOSFODNN7' + 'ABCDEFG';
const databaseTestValue = 'postgres://u' + ':pw12345@host/db';
const headerParts = '-----BEGIN RSA' + ' PRIVATE KEY-----';
assert.equal(matchSecret(`k = "${awsTestValue}"`)?.id, 'aws');
assert.equal(matchSecret(`url = "${databaseTestValue}"`)?.id, 'dburl');
assert.equal(matchSecret(headerParts)?.id, 'privkey');

// redaction: findings carry no secret values anywhere
const redactionMarker = 'zXq9Lm2Rt8VwPa4k';
const redact = analyze([{ path: 'a.js', size: 40, content: `const password = "${redactionMarker}";\n` }]);
assert.ok(redact.findings.some((f) => f.id === 'secret-generic'));
assert.ok(!JSON.stringify(redact).includes(redactionMarker), 'report has no value');
assert.ok(!toMarkdown(redact, 'x').includes(redactionMarker), 'markdown has no value');

const zipToken = 'SafeZipToken' + '987654321';
const zipPassword = 'SafeZipPassword' + '987654321';
const ignoredZipPassword = 'SafeIgnoredZipPassword' + '987654321';
const zipWriter = new ZipWriter(new BlobWriter());
await zipWriter.add('student-project/README.md', new TextReader('# Project\n'));
await zipWriter.add('student-project/.env', new TextReader(`API_TOKEN=${zipToken}\n`));
await zipWriter.add('student-project/src/config.js', new TextReader(`const password = "${zipPassword}";\n`));
await zipWriter.add('student-project/node_modules/ignored.js', new TextReader(`const password = "${ignoredZipPassword}";`));
await zipWriter.add('student-project/assets/image.png', new Uint8ArrayReader(new Uint8Array([137, 80, 78, 71, 0])));
await zipWriter.add('student-project/assets/oversized.txt', new TextReader('x'.repeat(8 * 1024 * 1024 + 1)));
const zipBlob = await zipWriter.close();
const zipReport = analyze(await readProjectZip(zipBlob));
const zipIds = zipReport.findings.map((finding) => finding.id);
assert.ok(zipIds.includes('env-file'), 'ZIP scan detects .env files');
assert.ok(zipIds.includes('secret-generic'), 'ZIP scan detects credential-like text');
assert.ok(!zipIds.includes('no-readme'), 'ZIP root folder is normalized');
assert.equal(zipReport.skippedDeps, 1, 'ZIP dependencies are ignored');
assert.equal(zipReport.skippedLarge, 1, 'ZIP oversized text is skipped');
assert.equal(zipReport.skippedBinary, 1, 'ZIP binary files are skipped');
assert.ok(!JSON.stringify(zipReport).includes(zipToken), 'ZIP report never stores secret value');
assert.ok(!JSON.stringify(zipReport).includes(zipPassword), 'ZIP report never stores password value');
assert.ok(!toMarkdown(zipReport, 'ZIP test').includes('SafeZip'), 'ZIP export never includes dummy credentials');
const sourceOnlyWriter = new ZipWriter(new BlobWriter());
await sourceOnlyWriter.add('src/index.js', new TextReader('const token = process.env.API_TOKEN;'));
const sourceOnlyFiles = await readProjectZip(await sourceOnlyWriter.close());
assert.equal(sourceOnlyFiles[0].path, 'src/index.js', 'source-only ZIP paths are not mistaken for wrapper folders');

// ignored dirs and oversized files are not scanned
const skippedFixtureValue = 'zXq9Lm2Rt8VwPa4k';
const skipped = analyze([
  { path: 'node_modules/x/a.js', size: 40, content: `const password = "${skippedFixtureValue}";` },
  { path: 'big.js', size: 9 * 1024 * 1024, scanState: 'metadata-only', exclusionReason: 'Per-file limit' },
]);
assert.ok(!skipped.findings.some((f) => f.id.startsWith('secret-')));
assert.equal(skipped.totalFiles, 2);
assert.equal(skipped.metadataOnly, 2);
assert.equal(skipped.skippedDeps, 1);
assert.ok(shouldReadText('src/large-config.ts', 600 * 1024), 'readable source files above the previous 512 KB cap are eligible');

const dependencyValue = 'DeepDependencySecret' + '99887766';
const dependencyFile = [{ path: `node_modules/pkg/config.js`, size: 50, content: `const token = "${dependencyValue}";` }];
assert.equal(analyze(dependencyFile).findings.some((finding) => finding.id === 'secret-generic'), false, 'dependency scan is off by default');
assert.equal(analyze(dependencyFile, { deepDependencies: true }).findings.some((finding) => finding.id === 'secret-generic'), true, 'opt-in dependency scan analyzes dependency text');

const releaseEvidence = {
  candidateCommit: 'abc1234',
  deploymentId: 'dep-healthy',
  deploymentStatus: 'Ready',
  deployedCommit: 'abc1234',
  readiness: 'healthy' as const,
  monitoringTelemetry: 'unavailable' as const,
  artifactEvidence: { status: 'match' as const, expected: [{ path: '/assets/app.js', sha256: 'abc' }], served: [{ path: '/assets/app.js', sha256: 'abc' }] },
  diagnosticSummary: 'Health checks passed; no failures reported.',
  deploymentUrl: 'https://candidate.deployxa.online',
};
const readyRelease = evaluateRelease(releaseEvidence, '2026-12-26T00:00:00.000Z');
assert.equal(readyRelease.outcome, 'Ready', 'complete healthy matching evidence is ready');
assert.equal(readyRelease.monitoringTelemetry, 'unavailable', 'missing monitoring is reported separately from release readiness');
assert.ok(renderReleaseMarkdown(readyRelease).includes('Outcome: Ready'));
assert.ok(renderReleaseMarkdown(readyRelease).includes('Monitoring telemetry: unavailable'));
assert.equal(evaluateRelease({ ...releaseEvidence, monitoringTelemetry: undefined }).monitoringTelemetry, 'not checked');
assert.equal(evaluateRelease({ ...releaseEvidence, artifactEvidence: { status: 'mismatch', reason: 'hash mismatch' } }).outcome, 'Blocked', 'confirmed served artifact mismatch is blocked');
assert.equal(evaluateRelease({ ...releaseEvidence, artifactEvidence: { status: 'unavailable', reason: 'timeout' } }).outcome, 'Not verified', 'unavailable served artifact evidence is not a pass');

assert.equal(evaluateRelease({ ...releaseEvidence, deploymentStatus: 'Failed' }).outcome, 'Blocked', 'failed deployment is blocked');
assert.equal(evaluateRelease({ ...releaseEvidence, deployedCommit: 'def4567' }).outcome, 'Blocked', 'revision mismatch is blocked');
assert.equal(evaluateRelease({ ...releaseEvidence, readiness: null, deployedCommit: null }).outcome, 'Not verified', 'missing telemetry is not a pass');

const privateDiagnostic = 'Build failed for token=do-not-export with Bearer abc123 and a private detail';
const diagnosticReport = evaluateRelease({ ...releaseEvidence, diagnosticSummary: privateDiagnostic });
assert.ok(!JSON.stringify(diagnosticReport).includes('do-not-export'), 'diagnostic credentials are redacted from JSON');
assert.ok(!renderReleaseMarkdown(diagnosticReport).includes('abc123 and a private detail'), 'diagnostic credentials are redacted from Markdown');

// Folder scan end-to-end: every selected file is accounted for and real text is read.
const folderConfig = new File(['const apiKey = process.env.API_KEY;\n'], 'config.ts', { type: 'text/plain' });
const folderImage = new File([new Uint8Array([137, 80, 78, 71, 0])], 'image.png', { type: 'image/png' });
const folderResult = await scanFolderFiles([
  { path: 'config.ts', file: folderConfig },
  { path: 'image.png', file: folderImage },
]);
assert.equal(folderResult.files.length, 2, 'folder demo accounts for every selected file');
assert.equal(folderResult.files.find((file) => file.path === 'config.ts')?.scanState, 'scanned');
assert.equal(folderResult.files.find((file) => file.path === 'image.png')?.scanState, 'metadata-only');

const dependencyFolderFile = new File(['const password = "FolderDependencyPass998877";\n'], 'config.js');
const dependencyFolderOff = await scanFolderFiles([{ path: 'node_modules/pkg/config.js', file: dependencyFolderFile }]);
assert.equal(dependencyFolderOff.files[0].scanState, 'metadata-only', 'folder dependency text is excluded by default');
const dependencyFolderOn = await scanFolderFiles(
  [{ path: 'node_modules/pkg/config.js', file: dependencyFolderFile }],
  { deepDependencies: true },
);
assert.equal(dependencyFolderOn.files[0].scanState, 'scanned', 'folder dependency text is scanned when opted in');
assert.equal(dependencyFolderOn.files[0].content?.includes('FolderDependencyPass998877'), true, 'folder opt-in reads dependency content');

const dependencyZipWriter = new ZipWriter(new BlobWriter());
await dependencyZipWriter.add('node_modules/pkg/config.js', new TextReader('const password = "ZipDependencyPass998877";\n'));
const dependencyZip = await dependencyZipWriter.close();
const dependencyZipOff = await readProjectZip(dependencyZip);
assert.equal(dependencyZipOff[0].scanState, 'metadata-only', 'ZIP dependency text is excluded by default');
const dependencyZipOn = await readProjectZip(dependencyZip, { deepDependencies: true });
assert.equal(dependencyZipOn[0].scanState, 'scanned', 'ZIP dependency text is scanned when opted in');
assert.equal(dependencyZipOn[0].content?.includes('ZipDependencyPass998877'), true, 'ZIP opt-in reads dependency content');

// ZIP correction end-to-end: replace one text entry, preserve unchanged entries, then rescan.
const correctionWriter = new ZipWriter(new BlobWriter());
await correctionWriter.add('README.md', new TextReader('# Demo\n'));
await correctionWriter.add('.gitignore', new TextReader('dist/\n'));
await correctionWriter.add('unchanged.txt', new TextReader('keep me'));
const correctionSource = await correctionWriter.close();
const correctedZip = await createZipWithTextChanges(correctionSource, new Map([['.gitignore', 'dist/\n.env\n.env.*\n!.env.example\nnode_modules/\n']]));
const correctedFiles = await readProjectZip(correctedZip);
assert.equal(correctedFiles.find((file) => file.path === '.gitignore')?.content, 'dist/\n.env\n.env.*\n!.env.example\nnode_modules/\n');
assert.equal(correctedFiles.find((file) => file.path === 'unchanged.txt')?.content, 'keep me');

console.log('All analyzer tests passed');