export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface ProjectFile {
  path: string;
  size: number;
  content?: string;
  scanState?: 'scanned' | 'metadata-only' | 'unreadable';
  exclusionReason?: string;
}

export interface Location {
  path: string;
  lines?: number[];
}

export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  why: string;
  fix: string;
  locations: Location[];
}

export interface Report {
  findings: Finding[];
  totalFiles: number;
  scanned: number;
  metadataOnly: number;
  unreadable: number;
  skippedDeps: number;
  skippedLarge: number;
  skippedBinary: number;
}

export const MAX_TEXT_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_TEXT_BYTES = 50 * 1024 * 1024;

export const IGNORED_DIRS = [
  'node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.venv', 'venv',
  '__pycache__', 'coverage', 'vendor', 'target', '.cache', '.turbo', 'Pods',
];

const TEXT_EXT = /\.(txt|md|json|jsonc|js|jsx|mjs|cjs|ts|tsx|py|rb|go|java|kt|php|cs|rs|sh|yml|yaml|toml|ini|cfg|conf|properties|env|html|css|scss|xml|gradle|tf|sql|pem|key|npmrc|gitignore)$/i;

export function isIgnoredPath(path: string): boolean {
  const parts = path.split('/');
  return parts.slice(0, -1).some((p) => IGNORED_DIRS.includes(p));
}

export function isDependencyPath(path: string): boolean {
  return path.split('/').slice(0, -1).some((part) => ['node_modules', 'vendor', 'venv', '.venv', 'Pods'].includes(part));
}

export function shouldReadText(path: string, size: number): boolean {
  if (size > MAX_TEXT_BYTES) return false;
  const name = path.split('/').pop() ?? '';
  return TEXT_EXT.test(name) || /^\.[\w.-]+$/.test(name) || !name.includes('.');
}

const base = (p: string) => p.split('/').pop() ?? p;

const PLACEHOLDER = /(your[_-]|xxx|changeme|change_me|example|placeholder|<[^>]+>|\$\{|process\.env|import\.meta\.env|os\.environ|getenv|\*{3,}|todo|dummy|sample|redacted)/i;

interface Rule { id: string; label: string; re: RegExp; severity: Severity; generic?: boolean }

const SECRET_RULES: Rule[] = [
  { id: 'aws', label: 'AWS access key ID', re: /\bAKIA[0-9A-Z]{16}\b/, severity: 'critical' },
  { id: 'github', label: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, severity: 'critical' },
  { id: 'stripe', label: 'Stripe live secret key', re: /\b[sr]k_live_[0-9a-zA-Z]{16,}\b/, severity: 'critical' },
  { id: 'slack', label: 'Slack token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/, severity: 'critical' },
  { id: 'google', label: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/, severity: 'high' },
  { id: 'privkey', label: 'Private key block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/, severity: 'critical' },
  { id: 'jwt', label: 'JSON Web Token', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/, severity: 'high' },
  { id: 'dburl', label: 'Database URL with embedded password', re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:@/]+:[^\s@/]{3,}@/i, severity: 'high' },
  { id: 'generic', label: 'Hard-coded secret assignment', re: /\b[\w.-]*(?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key|client[_-]?secret)[\w.-]*["']?\s*[:=]\s*["']?([^\s"',;]{8,})/i, severity: 'high', generic: true },
];

/** Returns the rule that matches a line, or null. Never returns the matched text. */
export function matchSecret(line: string): Rule | null {
  if (line.length > 2000) return null;
  for (const rule of SECRET_RULES) {
    const m = rule.re.exec(line);
    if (!m) continue;
    if (rule.generic) {
      const value = m[1] ?? '';
      if (PLACEHOLDER.test(value) || PLACEHOLDER.test(line)) continue;
      if (/^[A-Za-z_.]+(\(|$)/.test(value) && !/\d/.test(value)) continue; // identifiers, not values
    } else if (PLACEHOLDER.test(m[0]) && !rule.id.startsWith('aws')) {
      continue;
    }
    return rule;
  }
  return null;
}

const ENV_FILE = /^\.env(\..+)?$/i;
const ENV_TEMPLATE = /\.(example|sample|template|dist|defaults?)$/i;
const KEY_FILE = /(^id_(rsa|dsa|ecdsa|ed25519)$|\.(pem|p12|pfx|jks|keystore)$)/i;

const SEV_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function analyze(allFiles: ProjectFile[], options: { deepDependencies?: boolean } = {}): Report {
  const findings: Finding[] = [];
  const files = allFiles.filter((f) => !isIgnoredPath(f.path) || (options.deepDependencies && isDependencyPath(f.path)));
  const skippedDeps = allFiles.filter((f) => isIgnoredPath(f.path) && !(options.deepDependencies && isDependencyPath(f.path))).length;
  const skippedLarge = files.filter((f) => f.size > MAX_TEXT_BYTES).length;
  const skippedBinary = files.filter((f) => f.content === undefined && f.size <= MAX_TEXT_BYTES && f.scanState !== 'unreadable').length;
  const add = (f: Finding) => findings.push(f);
  const paths = files.map((f) => f.path);
  const rootNames = files.filter((f) => !f.path.includes('/')).map((f) => f.path.toLowerCase());

  // Environment and key files
  const envFiles = files.filter((f) => ENV_FILE.test(base(f.path)) && !ENV_TEMPLATE.test(base(f.path)));
  if (envFiles.length) {
    add({
      id: 'env-file', severity: 'high',
      title: 'Environment file in the project folder',
      why: 'Files like .env usually hold passwords and API keys. Anything pushed to GitHub stays in its history, even if you delete it later.',
      fix: 'Add .env to .gitignore, keep a .env.example with empty values, and rotate any key that was ever in the file.',
      locations: envFiles.map((f) => ({ path: f.path })),
    });
  }
  const keyFiles = files.filter((f) => KEY_FILE.test(base(f.path)));
  if (keyFiles.length) {
    add({
      id: 'key-file', severity: 'critical',
      title: 'Private key or certificate file',
      why: 'Key files such as .pem, .p12 or id_rsa grant access to servers or services. Publishing one makes it public.',
      fix: 'Remove the file from the project, add its pattern to .gitignore, and replace the key because it must be treated as exposed.',
      locations: keyFiles.map((f) => ({ path: f.path })),
    });
  }

  // Credential-like content
  const byRule = new Map<string, { rule: Rule; locs: Map<string, number[]> }>();
  for (const f of files) {
    if (f.content === undefined) continue;
    if (ENV_TEMPLATE.test(base(f.path))) continue;
    const lines = f.content.split(/\r?\n/);
    lines.forEach((line, i) => {
      const rule = matchSecret(line);
      if (!rule) return;
      let entry = byRule.get(rule.id);
      if (!entry) { entry = { rule, locs: new Map() }; byRule.set(rule.id, entry); }
      const arr = entry.locs.get(f.path) ?? [];
      if (arr.length < 20) arr.push(i + 1);
      entry.locs.set(f.path, arr);
    });
  }
  for (const { rule, locs } of byRule.values()) {
    add({
      id: `secret-${rule.id}`, severity: rule.severity,
      title: `Possible credential: ${rule.label}`,
      why: 'A value in this file looks like a real credential. The value is not shown here on purpose.',
      fix: 'Revoke or rotate the credential first, then load it from an environment variable and keep the file that holds it out of Git.',
      locations: [...locs.entries()].map(([path, lines]) => ({ path, lines })),
    });
  }

  // README, .gitignore, license
  if (!rootNames.some((n) => /^readme(\.\w+)?$/.test(n))) {
    add({
      id: 'no-readme', severity: 'medium', title: 'No README',
      why: 'Without a README, visitors and teachers cannot tell what the project does or how to run it.',
      fix: 'Create README.md with a one-line summary, setup steps, how to run it, and known limitations.',
      locations: [{ path: '(project root)' }],
    });
  }
  const gi = files.find((f) => f.path === '.gitignore');
  if (!gi) {
    add({
      id: 'no-gitignore', severity: 'high', title: 'No .gitignore',
      why: 'Without .gitignore, git add . will include dependencies, build output and secret files.',
      fix: 'Create .gitignore at the project root listing node_modules/, dist/, .env and other generated or private files.',
      locations: [{ path: '(project root)' }],
    });
  } else if (gi.content !== undefined) {
    const rules = gi.content.split(/\r?\n/).map((l) => l.trim());
    const hasEnv = rules.some((r) => /^\/?\*?\.env(\*|\.\*)?$/.test(r));
    const hasDeps = rules.some((r) => /^\/?node_modules\/?$/.test(r));
    const hasPkg = paths.includes('package.json');
    if (!hasEnv) {
      add({
        id: 'gitignore-env', severity: 'high', title: '.gitignore does not exclude .env files',
        why: 'Future .env files will be committed unless Git is told to skip them.',
        fix: 'Add the lines ".env" and ".env.*" (then "!.env.example") to .gitignore.',
        locations: [{ path: '.gitignore' }],
      });
    }
    if (hasPkg && !hasDeps) {
      add({
        id: 'gitignore-deps', severity: 'medium', title: '.gitignore does not exclude node_modules',
        why: 'Committing node_modules makes the repository huge and slow to clone.',
        fix: 'Add "node_modules/" to .gitignore. If it was already committed, run git rm -r --cached node_modules.',
        locations: [{ path: '.gitignore' }],
      });
    }
  }
  if (!rootNames.some((n) => /^(license|licence|copying)(\.\w+)?$/.test(n))) {
    add({
      id: 'no-license', severity: 'low', title: 'No LICENSE file',
      why: 'Without a license, others have no permission to reuse your code.',
      fix: 'Pick a license (MIT is common for coursework) and save it as LICENSE. Check your course rules first.',
      locations: [{ path: '(project root)' }],
    });
  }
  if (envFiles.length && !files.some((f) => ENV_FILE.test(base(f.path)) && ENV_TEMPLATE.test(base(f.path)))) {
    add({
      id: 'no-env-example', severity: 'low', title: 'No .env.example for your settings',
      why: 'Other people will not know which variables the project needs.',
      fix: 'Copy your .env to .env.example, delete every value, and commit only the example.',
      locations: [{ path: '(project root)' }],
    });
  }

  // Build configuration
  const pkgFiles = files.filter((f) => base(f.path) === 'package.json');
  for (const pkg of pkgFiles) {
    if (pkg.content === undefined) continue;
    let json: any;
    try { json = JSON.parse(pkg.content); } catch {
      add({
        id: `pkg-invalid-${pkg.path}`, severity: 'high', title: 'package.json is not valid JSON',
        why: 'npm cannot install or build a project whose package.json cannot be parsed.',
        fix: 'Open the file and look for trailing commas, missing quotes or leftover merge markers.',
        locations: [{ path: pkg.path }],
      });
      continue;
    }
    const scripts = json?.scripts ?? {};
    const deps = { ...(json?.dependencies ?? {}), ...(json?.devDependencies ?? {}) };
    if (!scripts.build && Object.keys(deps).length) {
      add({
        id: `pkg-build-${pkg.path}`, severity: 'medium', title: 'No "build" script in package.json',
        why: 'Hosting services and CI run npm run build. Without it, deployment will fail.',
        fix: 'Add a "build" entry under scripts, for example "build": "vite build".',
        locations: [{ path: pkg.path }],
      });
    }
    if (!scripts.start && !scripts.dev && Object.keys(deps).length) {
      add({
        id: `pkg-start-${pkg.path}`, severity: 'low', title: 'No "dev" or "start" script',
        why: 'People cloning your repository will not know how to run it.',
        fix: 'Add a "dev" or "start" script and mention it in the README.',
        locations: [{ path: pkg.path }],
      });
    }
    if (!json?.name) {
      add({
        id: `pkg-name-${pkg.path}`, severity: 'low', title: 'package.json has no name',
        why: 'Some tools and registries require a name field.',
        fix: 'Add a lowercase "name" field.',
        locations: [{ path: pkg.path }],
      });
    }
    const dir = pkg.path.includes('/') ? pkg.path.slice(0, pkg.path.lastIndexOf('/') + 1) : '';
    if (Object.keys(deps).length && !['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb'].some((l) => paths.includes(dir + l))) {
      add({
        id: `pkg-lock-${pkg.path}`, severity: 'low', title: 'No lockfile next to package.json',
        why: 'Without a lockfile, installs may pull different versions than the ones you tested.',
        fix: 'Run npm install once and commit package-lock.json.',
        locations: [{ path: pkg.path }],
      });
    }
  }
  const usesTs = paths.some((p) => /\.tsx?$/.test(p));
  if (usesTs && !paths.some((p) => base(p) === 'tsconfig.json')) {
    add({
      id: 'no-tsconfig', severity: 'low', title: 'TypeScript files but no tsconfig.json',
      why: 'Editors and builds need tsconfig.json to type-check consistently.',
      fix: 'Run npx tsc --init, or copy the tsconfig from your framework template.',
      locations: [{ path: '(project root)' }],
    });
  }

  findings.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
  const scanned = files.filter((file) => file.content !== undefined).length;
  const unreadable = allFiles.filter((file) => file.scanState === 'unreadable').length;
  return {
    findings,
    totalFiles: allFiles.length,
    scanned,
    metadataOnly: allFiles.length - scanned - unreadable,
    unreadable,
    skippedDeps,
    skippedLarge,
    skippedBinary,
  };
}

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];

export function toMarkdown(report: Report, projectName: string): string {
  const out: string[] = [];
  out.push(`# RepoReady checklist: ${projectName}`, '');
  out.push('> Screening tool only. This is not a complete security audit. Secret values are never included in this file.', '');
  out.push(`Files scanned: ${report.scanned} | dependency files skipped: ${report.skippedDeps} | oversized files skipped: ${report.skippedLarge}`, '');
  if (!report.findings.length) out.push('No issues found by the built-in checks. Review your project manually before publishing.', '');
  for (const sev of SEVERITIES) {
    const group = report.findings.filter((f) => f.severity === sev);
    if (!group.length) continue;
    out.push(`## ${sev[0].toUpperCase() + sev.slice(1)} (${group.length})`, '');
    for (const f of group) {
      out.push(`- [ ] **${f.title}**`, `  - Why: ${f.why}`, `  - Fix: ${f.fix}`, '  - Where:');
      for (const l of f.locations) {
        out.push(`    - \`${l.path}\`${l.lines?.length ? ` (line ${l.lines.join(', ')})` : ''}`);
      }
    }
    out.push('');
  }
  return out.join('\n');
}