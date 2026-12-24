import type { ProjectFile } from './analyzer.ts';

// Fake, non-working values assembled at runtime so no real-looking key sits in this source file.
const fakeAws = 'AKIA' + 'IOSFODNN7' + 'ABCDEFG';
const fakePass = 'hunter2' + 'hunter2';

const f = (path: string, content: string): ProjectFile => ({ path, size: content.length, content });

export const SAMPLE_NAME = 'sample-student-app (built-in demo)';

export function buildSample(): ProjectFile[] {
  return [
    f('package.json', JSON.stringify({ name: 'student-app', version: '0.1.0', dependencies: { react: '^18.3.1', express: '^4.19.0' } }, null, 2)),
    f('.env', `DATABASE_URL=postgres://admin:${fakePass}@db.example.test:5432/app\nSESSION_SECRET=${fakePass}\n`),
    f('src/server.js', `const AWS_KEY = "${fakeAws}";\nconst port = process.env.PORT || 3000;\nconst password = "${fakePass}";\n`),
    f('src/index.js', `console.log('hello');\nconst token = process.env.API_TOKEN;\n`),
    f('deploy/id_rsa', 'not a real key'),
    { path: 'node_modules/left-pad/index.js', size: 100, content: `const password = "${fakePass}";` },
    { path: 'assets/demo-video.mp4', size: 40 * 1024 * 1024 },
  ];
}