import assert from 'node:assert/strict';
import { analyze, matchSecret, toMarkdown } from '../src/lib/analyzer.ts';
import { buildSample } from '../src/lib/sample.ts';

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
assert.ok(matchSecret('password = "s3cretValue99"'));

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

console.log('All analyzer tests passed');