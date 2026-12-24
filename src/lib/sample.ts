import type { ProjectFile } from './analyzer.ts';

// Fake, non-working values assembled at runtime so no real-looking key sits in this source file.
const fakeAws = 'AKIA' + 'IOSFODNN7' + 'ABCDEFG';
const fakePass = 'hunter2' + 'hunter2';

const f = (path: string, content: string): ProjectFile => ({ path, size: content.length, content });

export const SAMPLE_NAME = 'sample-student-app (built-in demo)';
export const CLEAN_NAME = 'clean-student-app (built-in clean sample)';

export function buildCleanSample(): ProjectFile[] {
  return [
    f('README.md', '# Clean app\n\nRun with npm install and npm run dev.\n'),
    f('LICENSE', 'MIT License'),
    f('.gitignore', 'node_modules/\ndist/\n.env\n.env.*\n!.env.example\n'),
    f('.env.example', 'API_TOKEN=\n'),
    f('package.json', JSON.stringify({ name: 'clean-app', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { react: '^18.3.1' } }, null, 2)),
    f('package-lock.json', '{}'),
    f('src/index.ts', 'const token = process.env.API_TOKEN;\nconst apiKey = import.meta.env.VITE_KEY;\n'),
    f('tsconfig.json', '{}'),
  ];
}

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