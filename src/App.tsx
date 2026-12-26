import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import ScanningApp from './ScanningApp';
import {
  analyze, shouldReadText, isIgnoredPath, toMarkdown, SEVERITIES,
  type Report, type ProjectFile, type Severity,
} from './lib/analyzer';
import { readProjectZip } from './lib/zip-import';

const SEV_STYLE: Record<Severity, { label: string; chip: string; bar: string }> = {
  critical: { label: 'Critical', chip: 'bg-red-500/15 text-red-300 ring-red-400/40', bar: 'bg-red-400' },
  high: { label: 'High', chip: 'bg-orange-500/15 text-orange-300 ring-orange-400/40', bar: 'bg-orange-400' },
  medium: { label: 'Medium', chip: 'bg-amber-400/15 text-amber-200 ring-amber-300/40', bar: 'bg-amber-300' },
  low: { label: 'Low', chip: 'bg-sky-400/15 text-sky-200 ring-sky-300/40', bar: 'bg-sky-300' },
};

interface ScanSnapshot {
  report: Report;
  name: string;
  source: 'folder' | 'zip';
  manuallyChecked: Set<string>;
}

function LegacyApp() {
  const [report, setReport] = useState<Report | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<Severity | 'all'>('all');
  const [comparison, setComparison] = useState<ScanSnapshot | null>(null);
  const [scanSource, setScanSource] = useState<'folder' | 'zip'>('folder');
  const rescanRequested = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);

  const run = (files: ProjectFile[], label: string, source: 'folder' | 'zip', previous: ScanSnapshot | null = null) => {
    const nextReport = analyze(files);
    setReport(nextReport);
    setName(label);
    setScanSource(source);
    setComparison(previous);
    const nextIds = new Set(nextReport.findings.map((finding) => finding.id));
    setDone(previous ? new Set([...previous.manuallyChecked].filter((id) => nextIds.has(id))) : new Set());
    setFilter('all');
    setError('');
  };

  const finishScan = (files: ProjectFile[], label: string, source: 'folder' | 'zip') => {
    const compareWithPrevious = rescanRequested.current && report !== null;
    rescanRequested.current = false;
    const sameProject = source === scanSource && label.toLowerCase() === name.toLowerCase();
    const previous = compareWithPrevious && report && sameProject
      ? { report, name, source, manuallyChecked: new Set(done) }
      : null;
    run(files, label, source, previous);
    if (compareWithPrevious && !sameProject) {
      setError('This is a different project or input type, so it was scanned without comparing it to the previous scan.');
    }
  };

  const onPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!list.length) return;
    setBusy(true);
    setError('');
    try {
      const root = (list[0].webkitRelativePath || list[0].name).split('/')[0];
      const files: ProjectFile[] = await Promise.all(
        list.map(async (f) => {
          const parts = (f.webkitRelativePath || f.name).split('/');
          const path = parts.length > 1 ? parts.slice(1).join('/') : parts[0];
          const file: ProjectFile = { path, size: f.size };
          if (!isIgnoredPath(path) && shouldReadText(path, f.size)) {
            try { file.content = await f.text(); } catch { /* unreadable: treated as binary */ }
          }
          return file;
        }),
      );
      finishScan(files, root, 'folder');
    } catch {
      setError('Could not read that folder. Try selecting it again.');
    } finally {
      setBusy(false);
    }
  };

  const onZipPick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setError('Choose a ZIP archive ending in .zip.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const files = await readProjectZip(file);
      finishScan(files, file.name.replace(/\.zip$/i, ''), 'zip');
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      setError(message.startsWith('ZIP ') || message.startsWith('Password-protected') || message.startsWith('A ZIP entry')
        ? message
        : 'Could not safely read this ZIP. Check that it is valid, unencrypted, and try again.');
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(() => {
    const c: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
    report?.findings.forEach((f) => { c[f.severity]++; });
    return c;
  }, [report]);

  const comparisonCounts = useMemo(() => {
    if (!comparison || !report) return null;
    const currentIds = new Set(report.findings.map((finding) => finding.id));
    const resolved = comparison.report.findings.filter((finding) => !currentIds.has(finding.id));
    const stillDetected = comparison.report.findings.filter((finding) => currentIds.has(finding.id));
    const manuallyCheckedStillDetected = stillDetected.filter((finding) => comparison.manuallyChecked.has(finding.id));
    return { resolved, stillDetected, manuallyCheckedStillDetected };
  }, [comparison, report]);

  const download = () => {
    if (!report) return;
    const blob = new Blob([toMarkdown(report, name)], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'repoready-checklist.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const toggle = (id: string) =>
    setDone((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="min-h-screen bg-gradient-to-b from-navy-950 via-navy-900 to-navy-950">
      <header className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-5">
        <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
          <rect width="34" height="34" rx="9" fill="#0e2a47" />
          <path d="M9 17.5l5.5 5.5L25 11" fill="none" stroke="#22d3ee" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="font-display text-xl font-semibold tracking-tight text-[#F8FAFC]">RepoReady</span>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 pb-16">
        <section className="pt-4">
          <div>
            <h1 className="max-w-2xl font-display text-3xl font-bold leading-tight text-[#F8FAFC] sm:text-5xl">
              Check your project before it goes on GitHub
            </h1>
            <p className="mt-4 max-w-xl text-[#CBD5E1]">
              Select a local project folder or ZIP archive. RepoReady checks its files for possible secrets, missing files and build problems. GitHub URLs and Git history are not scanned.
            </p>
          </div>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              onClick={() => { rescanRequested.current = false; input.current?.click(); }}
              disabled={busy}
              className="min-h-[44px] rounded-xl bg-cyan-400 px-5 font-semibold text-[#07111F] shadow-lg shadow-cyan-500/20 transition hover:bg-cyan-300 active:scale-95 disabled:opacity-60"
            >
              {busy ? 'Scanning…' : 'Select project folder'}
            </button>
            <button
              onClick={() => { rescanRequested.current = false; zipInput.current?.click(); }}
              disabled={busy}
              className="min-h-[44px] rounded-xl border border-cyan-300 px-5 font-semibold text-[#E2E8F0] transition hover:bg-cyan-400/10 active:scale-95 disabled:opacity-60"
            >
              Open ZIP file
            </button>
            <input
              ref={input}
              type="file"
              className="hidden"
              onChange={onPick}
              aria-label="Select project folder"
              {...({ webkitdirectory: '', directory: '', multiple: true } as object)}
            />
            <input ref={zipInput} type="file" accept=".zip,application/zip" className="hidden" onChange={onZipPick} aria-label="Open ZIP file" />
          </div>
          {error && <p role="alert" className="mt-3 text-red-300">{error}</p>}
        </section>

        <aside role="note" className="rounded-2xl border border-amber-300/40 bg-amber-300/10 p-4 sm:p-5">
          <p className="font-display font-semibold text-[#F8FAFC]">This is a screening tool, not a security audit</p>
          <div>
            <p className="mt-1 text-sm text-[#CBD5E1]">
              Pattern checks can miss secrets or report harmless values. A clean result does not mean your project is safe. Only selected local files are checked, not Git history. Secret values are never shown or exported.
            </p>
          </div>
        </aside>

        {!report && !busy && (
          <section className="rounded-2xl border border-dashed border-slate-500 p-8 text-center text-[#CBD5E1]">
            <p className="font-display text-lg font-semibold text-[#F8FAFC]">Ready when you are</p>
            <p className="mt-1 text-sm text-[#CBD5E1]">Select a local project folder or open a ZIP file to see a scan report.</p>
          </section>
        )}

        {report && (
          <section aria-live="polite" className="space-y-5">
            <div className="rounded-2xl border border-slate-500 bg-navy-800/60 p-4 sm:p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-widest text-cyan-300">Latest scan</p>
                  <h2 className="mt-1 break-all font-display text-xl font-semibold text-[#F8FAFC]">{name}</h2>
                  <p className="mt-1 text-sm text-[#CBD5E1]">
                    {report.scanned} files scanned · {report.skippedDeps} ignored · {report.skippedLarge} oversized skipped · {report.skippedBinary} non-text skipped
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => { rescanRequested.current = true; (scanSource === 'zip' ? zipInput : input).current?.click(); }}
                    disabled={busy}
                    className="min-h-[44px] rounded-xl bg-cyan-400 px-4 font-semibold text-[#07111F] transition hover:bg-cyan-300 active:scale-95 disabled:opacity-60"
                  >
                    {busy ? 'Scanning…' : 'Fix & Rescan'}
                  </button>
                  <button
                    onClick={download}
                    className="min-h-[44px] rounded-xl border border-cyan-300 px-4 font-semibold text-[#E2E8F0] transition hover:bg-cyan-400/10 active:scale-95"
                  >
                    Export checklist
                  </button>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
                <button
                  onClick={() => setFilter('all')}
                  aria-pressed={filter === 'all'}
                  className={`min-h-[44px] rounded-xl px-3 py-2 text-left text-sm ring-1 transition ${filter === 'all' ? 'bg-cyan-400/20 ring-cyan-300' : 'ring-slate-500 hover:bg-navy-700/50'}`}
                >
                  <span className="block text-lg font-semibold text-[#F8FAFC]">{report.findings.length}</span>All
                </button>
                {SEVERITIES.map((s) => (
                  <button
                    key={s}
                    onClick={() => setFilter(s)}
                    aria-pressed={filter === s}
                    className={`min-h-[44px] rounded-xl px-3 py-2 text-left text-sm ring-1 transition ${filter === s ? 'bg-cyan-400/20 ring-cyan-300' : 'ring-slate-500 hover:bg-navy-700/50'}`}
                  >
                    <span className="block text-lg font-semibold text-[#F8FAFC]">{counts[s]}</span>{SEV_STYLE[s].label}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-sm text-[#CBD5E1]">{done.size} of {report.findings.length} manually checked. A checkmark is not proof an issue is resolved.</p>
            </div>

            {comparisonCounts && comparison && (
              <section aria-label="Scan comparison" className="rounded-2xl border border-cyan-300/30 bg-cyan-300/5 p-4 sm:p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-display text-lg font-semibold text-[#F8FAFC]">Rescan comparison</h3>
                  <p className="text-sm text-[#CBD5E1]">Compared with {comparison.name}</p>
                </div>
                <p className="mt-1 text-sm text-[#CBD5E1]">“No longer detected” means these checks did not find the issue again. It does not prove the project or file is safe. Manual checks are tracked separately.</p>
                <div className="mt-4 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-emerald-300/25 bg-emerald-300/5 p-3">
                    <span className="block text-2xl font-semibold text-[#F8FAFC]">{comparisonCounts.resolved.length}</span>
                    <span className="text-sm text-[#CBD5E1]">No longer detected</span>
                  </div>
                  <div className="rounded-xl border border-amber-300/25 bg-amber-300/5 p-3">
                    <span className="block text-2xl font-semibold text-[#F8FAFC]">{comparisonCounts.stillDetected.length}</span>
                    <span className="text-sm text-[#CBD5E1]">Still detected</span>
                  </div>
                  <div className="rounded-xl border border-slate-500 bg-navy-900/70 p-3">
                    <span className="block text-2xl font-semibold text-[#F8FAFC]">{comparisonCounts.manuallyCheckedStillDetected.length}</span>
                    <span className="text-sm text-[#CBD5E1]">Previously checked, still detected</span>
                  </div>
                </div>
                {comparisonCounts.resolved.length > 0 && (
                  <ul className="mt-4 space-y-2" aria-label="Findings no longer detected">
                    {comparisonCounts.resolved.map((finding) => (
                      <li key={finding.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-slate-500 pt-2 text-sm">
                        <span className="font-medium text-[#F8FAFC]">{finding.title}</span>
                        <span className="text-[#CBD5E1]">No longer detected by the new scan</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {report.findings.length === 0 && (
              <div className="rounded-2xl border border-emerald-400/40 bg-emerald-400/10 p-5">
                <p className="font-semibold text-[#F8FAFC]">No issues found by the built-in checks.</p>
                <p className="mt-1 text-sm text-[#CBD5E1]">Still review your project by hand before publishing.</p>
              </div>
            )}

            <div className="flex flex-wrap items-end justify-between gap-2 border-b border-navy-800 pb-2">
              <div>
                <h3 className="font-display text-xl font-semibold text-[#F8FAFC]">Prioritized findings</h3>
                <p className="text-sm text-[#CBD5E1]">Highest severity first. Start with critical and high items.</p>
              </div>
              {comparisonCounts && <span className="text-xs text-[#CBD5E1]">Status reflects scan comparison, not manual review</span>}
            </div>

            {SEVERITIES.filter((s) => filter === 'all' || filter === s).map((s) => {
              const group = report.findings.filter((f) => f.severity === s);
              if (!group.length) return null;
              return (
                <div key={s} className="space-y-3">
                  <h4 className="flex items-center gap-2 font-display text-lg font-semibold text-[#F8FAFC]">
                    <span className={`h-2.5 w-2.5 ${SEV_STYLE[s].bar}`} aria-hidden="true" />
                    {SEV_STYLE[s].label} ({group.length})
                  </h4>
                  {group.map((f) => (
                    <article key={f.id} className={`rounded-2xl border border-slate-500 bg-navy-800/60 p-4 sm:p-5 ${done.has(f.id) ? 'opacity-60' : ''}`}>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                      <label className="flex min-h-[44px] min-w-0 cursor-pointer items-start gap-3">
                        <input
                          type="checkbox"
                          checked={done.has(f.id)}
                          onChange={() => toggle(f.id)}
                          className="mt-1.5 h-5 w-5 shrink-0 accent-cyan-400"
                          aria-label={`Mark ${f.title} as manually checked`}
                        />
                        <span>
                          <span className={`mb-1 mr-2 inline-block rounded px-2 py-0.5 text-xs font-semibold ring-1 ${SEV_STYLE[f.severity].chip}`}>
                            {SEV_STYLE[f.severity].label}
                          </span>
                          <span className="font-semibold text-[#F8FAFC]">{f.title}</span>
                        </span>
                      </label>
                      {comparison && (
                        <span className={`rounded px-2 py-1 text-xs font-semibold ${comparison.report.findings.some((previous) => previous.id === f.id) ? 'bg-amber-300/10 text-amber-100' : 'bg-sky-300/10 text-sky-100'}`}>
                          {comparison.report.findings.some((previous) => previous.id === f.id) ? 'Still detected' : 'New finding'}
                        </span>
                      )}
                      </div>
                      <div className="space-y-2 pl-8 text-sm">
                        {done.has(f.id) && <p className="text-xs font-medium text-[#CBD5E1]">Manually checked; this does not mark the finding as resolved.</p>}
                        <p className="text-[#CBD5E1]">{f.why}</p>
                        <p className="text-[#CBD5E1]"><strong className="font-semibold text-[#F8FAFC]">How to fix: </strong>{f.fix}</p>
                        <ul className="space-y-1">
                          {f.locations.map((l) => (
                            <li key={l.path} className="break-all rounded-lg bg-navy-950/70 px-3 py-2 font-mono text-sm text-[#CBD5E1]">
                              {l.path}{l.lines?.length ? ` · line ${l.lines.join(', ')}` : ''}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </article>
                  ))}
                </div>
              );
            })}
          </section>
        )}
      </main>

      <footer className="border-t border-slate-700 px-4 py-6 text-center text-sm text-[#CBD5E1]">
        Runs locally in your browser. No uploads, no accounts, no tracking.
      </footer>
    </div>
  );
}

export default function App() {
  return <ScanningApp />;
}