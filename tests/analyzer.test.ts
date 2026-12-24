import assert from 'node:assert/strict';
import { analyze, matchSecret, toMarkdown } from '../src/lib/analyzer.ts';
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
assert.equal(matchSecret('k = "AKIAIOSFODNN7ABCDEFG"')?.id, 'aws');
assert.equal(matchSecret('url = "postgres://u:pw12345@host/db"')?.id, 'dburl');
assert.equal(matchSecret('-----BEGIN RSA PRIVATE KEY-----')?.id, 'privkey');

// redaction: findings carry no secret values anywhere
const secretValue = 'zXq9Lm2Rt8VwPa4k';
const redact = analyze([{ path: 'a.js', size: 40, content: `const password = "${secretValue}";\n` }]);
assert.ok(redact.findings.some((f) => f.id === 'secret-generic'));
assert.ok(!JSON.stringify(redact).includes(secretValue), 'report has no value');
assert.ok(!toMarkdown(redact, 'x').includes(secretValue), 'markdown has no value');

// ignored dirs and oversized files are not scanned
const skipped = analyze([
  { path: 'node_modules/x/a.js', size: 40, content: 'const password = "zXq9Lm2Rt8VwPa4k";' },
  { path: 'big.js', size: 600 * 1024 },
]);
assert.ok(!skipped.findings.some((f) => f.id.startsWith('secret-')));

console.log('All analyzer tests passed');