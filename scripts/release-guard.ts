import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { evaluateRelease, renderReleaseMarkdown, type ArtifactEvidence, type MonitoringTelemetry, type Readiness, type ReleaseEvidence } from '../src/lib/release-guard.ts';
import { verifyPublicAssets } from './served-artifacts.ts';

interface EvidenceInput {
  deploymentId?: unknown;
  deploymentStatus?: unknown;
  deployedCommit?: unknown;
  readiness?: unknown;
  monitoringTelemetry?: unknown;
  artifactEvidence?: unknown;
  diagnosticSummary?: unknown;
  deploymentUrl?: unknown;
}

function getOption(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function runCheck(args: string[]): void {
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error('Run release verification through the npm script so npm can locate its CLI.');

  const result = spawnSync(process.execPath, [npmCli, ...args], {
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0) throw new Error(`Required check failed: npm ${args.join(' ')}`);
}

function readCandidateCommit(): string | null {
  try {
    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trim();
    if (status) return null;
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function makeEvidence(candidateCommit: string | null, input: EvidenceInput | null): ReleaseEvidence {
  const readiness = input?.readiness === 'healthy' || input?.readiness === 'unhealthy' ? input.readiness as Readiness : null;
  const monitoringTelemetry = input?.monitoringTelemetry === 'available' || input?.monitoringTelemetry === 'unavailable'
    ? input.monitoringTelemetry as MonitoringTelemetry
    : null;
  return {
    candidateCommit,
    deploymentId: asText(input?.deploymentId),
    deploymentStatus: asText(input?.deploymentStatus),
    deployedCommit: asText(input?.deployedCommit),
    readiness,
    monitoringTelemetry,
    artifactEvidence: input?.artifactEvidence && typeof input.artifactEvidence === 'object'
      ? input.artifactEvidence as ArtifactEvidence
      : null,
    diagnosticSummary: asText(input?.diagnosticSummary),
    deploymentUrl: asText(input?.deploymentUrl),
  };
}

async function main(): Promise<void> {
  const evidencePath = getOption('--evidence');
  const outputDirectory = resolve(getOption('--output-dir') ?? 'artifacts/release-guard');

  runCheck(['test']);
  runCheck(['run', 'build']);

  let input: EvidenceInput | null = null;
  if (evidencePath) {
    try {
      const parsed: unknown = JSON.parse(await readFile(resolve(evidencePath), 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed as EvidenceInput;
    } catch {
      console.error('Deployxa evidence could not be read; the report will be Not verified.');
    }
  }

  const candidateCommit = readCandidateCommit();
  if (process.argv.includes('--verify-url') && input?.deploymentUrl) {
    const verified = await verifyPublicAssets(String(input.deploymentUrl));
    input.artifactEvidence = verified;
  }
  const report = evaluateRelease(makeEvidence(candidateCommit, input));
  if (!candidateCommit) report.reasons.push('The worktree is not clean or its Git commit could not be determined.');

  const markdownPath = resolve(outputDirectory, 'release-guard.md');
  const jsonPath = resolve(outputDirectory, 'release-guard.json');
  await mkdir(dirname(markdownPath), { recursive: true });
  await writeFile(markdownPath, renderReleaseMarkdown(report), 'utf8');
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log(`Release Guard: ${report.outcome}`);
  console.log(`Markdown report: ${markdownPath}`);
  console.log(`JSON report: ${jsonPath}`);
  if (report.outcome === 'Blocked') process.exitCode = 1;
  else if (report.outcome === 'Not verified') process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Release verification could not complete.');
  process.exitCode = 1;
});