export type ReleaseOutcome = 'Ready' | 'Blocked' | 'Not verified';
export type Readiness = 'healthy' | 'unhealthy' | null;
export type MonitoringTelemetry = 'available' | 'unavailable' | 'not checked';
export type ArtifactIntegrity = 'match' | 'mismatch' | 'unavailable' | 'not checked';

export interface AssetManifestEntry { path: string; sha256: string }

export interface ArtifactEvidence {
  status: ArtifactIntegrity;
  expected?: AssetManifestEntry[];
  served?: AssetManifestEntry[];
  reason?: string;
}

export interface ReleaseEvidence {
  candidateCommit: string | null;
  deploymentId: string | null;
  deploymentStatus: string | null;
  deployedCommit: string | null;
  readiness: Readiness;
  monitoringTelemetry?: MonitoringTelemetry | null;
  artifactEvidence?: ArtifactEvidence | null;
  diagnosticSummary: string | null;
  deploymentUrl?: string | null;
}

export interface ReleaseReport {
  outcome: ReleaseOutcome;
  generatedAt: string;
  candidateCommit: string | null;
  deployment: {
    id: string | null;
    status: string | null;
    deployedCommit: string | null;
    url: string | null;
  };
  readiness: Readiness;
  monitoringTelemetry: MonitoringTelemetry;
  artifactIntegrity: ArtifactEvidence;
  diagnosticSummary: string;
  reasons: string[];
}

const BLOCKED_STATUSES = new Set(['failed', 'error', 'cancelled', 'canceled', 'unhealthy']);
const READY_STATUSES = new Set(['ready', 'succeeded', 'success']);

function safeCommit(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? '';
  return /^[a-f0-9]{7,64}$/i.test(normalized) ? normalized : null;
}

function safeDeploymentId(value: string | null): string | null {
  const normalized = value?.trim() ?? '';
  return /^[a-z0-9._:-]{1,128}$/i.test(normalized) ? normalized : null;
}

function safeStatus(value: string | null): string | null {
  const normalized = value?.trim() ?? '';
  return /^[a-z][a-z -]{0,31}$/i.test(normalized) ? normalized : null;
}

function safeDeploymentUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    url.search = '';
    url.hash = '';
    return url.href.length <= 300 ? url.href : null;
  } catch {
    return null;
  }
}

export function redactDiagnosticSummary(value: string | null): string {
  if (!value?.trim()) return 'No diagnostic summary was provided.';

  return value
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\bdxa_[A-Za-z0-9_-]+\b/g, '[REDACTED_DEPLOYXA_KEY]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED_CREDENTIAL]')
    .replace(/(https?:\/\/[^\s/:@]+):[^\s/@]+@/gi, '$1:[REDACTED]@')
    .replace(/([?&](?:token|key|secret|password|auth|api[_-]?key)=)[^&#\s]*/gi, '$1[REDACTED]')
    .replace(/\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 500);
}

export function evaluateRelease(evidence: ReleaseEvidence, generatedAt = new Date().toISOString()): ReleaseReport {
  const reasons: string[] = [];
  const safeStatusValue = safeStatus(evidence.deploymentStatus);
  const status = safeStatusValue?.toLowerCase() ?? null;
  const candidateCommit = safeCommit(evidence.candidateCommit);
  const deployedCommit = safeCommit(evidence.deployedCommit);
  const deploymentId = safeDeploymentId(evidence.deploymentId);

  if (status && BLOCKED_STATUSES.has(status)) reasons.push(`Deployment status is ${status}.`);
  if (evidence.readiness === 'unhealthy') reasons.push('Deployment readiness is unhealthy.');
  if (evidence.artifactEvidence?.status === 'mismatch') reasons.push('Confirmed deployed artifact mismatch: served JS/CSS hashes differ from the built manifest.');
  if (candidateCommit && deployedCommit && candidateCommit.toLowerCase() !== deployedCommit.toLowerCase()) {
    reasons.push('The deployed revision does not match the tested candidate commit.');
  }

  if (!candidateCommit) reasons.push('The tested candidate commit is unavailable or invalid.');
  if (!deploymentId) reasons.push('Deployment ID is unavailable.');
  if (!status) reasons.push('Deployment status is unavailable or invalid.');
  if (!evidence.readiness) reasons.push('Readiness evidence is unavailable.');
  if (!deployedCommit) reasons.push('The deployed revision is unavailable or invalid.');
  if (!evidence.diagnosticSummary?.trim()) reasons.push('Diagnostic summary is unavailable.');
  if (!evidence.artifactEvidence || evidence.artifactEvidence.status === 'not checked') {
    reasons.push('Served artifact integrity evidence is not checked.');
  } else if (evidence.artifactEvidence.status === 'unavailable') {
    reasons.push('Served artifact integrity evidence is unavailable.');
  }

  const hasRequiredEvidence = Boolean(
    candidateCommit && deploymentId && status && evidence.readiness && deployedCommit && evidence.diagnosticSummary?.trim()
      && evidence.artifactEvidence?.status === 'match',
  );

  let outcome: ReleaseOutcome = 'Not verified';
  if (reasons.some((reason) => reason.startsWith('Deployment status is')
    || reason === 'Deployment readiness is unhealthy.'
    || reason === 'The deployed revision does not match the tested candidate commit.'
    || reason.startsWith('Confirmed deployed artifact mismatch'))) {
    outcome = 'Blocked';
  } else if (hasRequiredEvidence && status && READY_STATUSES.has(status) && evidence.readiness === 'healthy') {
    outcome = 'Ready';
  } else if (hasRequiredEvidence) {
    reasons.push(`Deployment status "${status}" is not a documented successful terminal status.`);
  }

  return {
    outcome,
    generatedAt,
    candidateCommit,
    deployment: {
      id: deploymentId,
      status: safeStatusValue,
      deployedCommit,
      url: safeDeploymentUrl(evidence.deploymentUrl),
    },
    readiness: evidence.readiness,
    monitoringTelemetry: evidence.monitoringTelemetry === 'available' || evidence.monitoringTelemetry === 'unavailable'
      ? evidence.monitoringTelemetry
      : 'not checked',
    artifactIntegrity: evidence.artifactEvidence ?? { status: 'not checked' },
    diagnosticSummary: redactDiagnosticSummary(evidence.diagnosticSummary),
    reasons,
  };
}

export function renderReleaseMarkdown(report: ReleaseReport): string {
  const reasons = report.reasons.length ? report.reasons.map((reason) => `- ${reason}`).join('\n') : '- All required evidence passed.';
  const deploymentLink = report.deployment.url ? `[Open deployment](${report.deployment.url})` : 'Not available';
  return [
    '# RepoReady Release Guard',
    '',
    `**Outcome: ${report.outcome}**`,
    '',
    `- Generated: ${report.generatedAt}`,
    `- Candidate commit: ${report.candidateCommit ?? 'Not available'}`,
    `- Deployment ID: ${report.deployment.id ?? 'Not available'}`,
    `- Deployment status: ${report.deployment.status ?? 'Not available'}`,
    `- Deployed commit: ${report.deployment.deployedCommit ?? 'Not available'}`,
    `- Readiness: ${report.readiness ?? 'Not available'}`,
    `- Monitoring telemetry: ${report.monitoringTelemetry}`,
    `- Served artifact integrity: ${report.artifactIntegrity.status}`,
    `- Expected assets: ${report.artifactIntegrity.expected?.length ?? 0}`,
    `- Served assets: ${report.artifactIntegrity.served?.length ?? 0}`,
    `- Artifact detail: ${report.artifactIntegrity.reason ?? 'No additional artifact detail.'}`,
    `- Deployment link: ${deploymentLink}`,
    '',
    '## Diagnostics',
    '',
    report.diagnosticSummary,
    '',
    '## Decision details',
    '',
    reasons,
    '',
    'Evidence is incomplete unless the outcome is Ready. This report is not a substitute for reviewing the deployment.',
    '',
  ].join('\n');
}