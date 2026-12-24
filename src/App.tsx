import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  analyze, shouldReadText, isIgnoredPath, toMarkdown, SEVERITIES,
  type Report, type ProjectFile, type Severity,
} from './lib/analyzer';
import { buildSample, buildCleanSample, SAMPLE_NAME, CLEAN_NAME } from './lib/sample';

const SEV_STYLE: Record<Severity, { label: string; chip: string; bar: string }> = {
  critical: { label: 'Critical', chip: 'bg-red-500/15 text-red-300 ring-red-400/40', bar: 'bg-red-400' },
  high: { label: 'High', chip: 'bg-orange-500/15 text-orange-300 ring-orange-400/40', bar: 'bg-orange-400' },
  medium: { label: 'Medium', chip: 'bg-amber-400/15 text-amber-200 ring-amber-300/40', bar: 'bg-amber-300' },
  low: { label: 'Low', chip: 'bg-sky-400/15 text-sky-200 ring-sky-300/40', bar: 'bg-sky-300' },
};

export default function App() {
  const [report, setReport] = useState<Report | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<Severity | 'all'>('all');
  const input = useRef<HTMLInputElement>(null);

  const run = (files: ProjectFile[], label: string) => {
    setReport(analyze(files));
    setName(label);
    setDone(new Set());
    setFilter('all');
    setError('');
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
      run(files, root);
    } catch {
      setError('Could not read that folder. Try selecting it again.');
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(() => {
    const c: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
    report?.findings.forEach((f) => { c[f.severity]++; });
    return c;
  }, [report]);

  const download = () => {
    if (!report) return;
    const blob = new Blob([toMarkdown(report, name)], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'repoready-checklist.md';
    a.click();
    URL.revokeObjectURL(url);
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
        <span className="font-display text-xl font-semibold tracking-tight text-white">RepoReady</span>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 pb-16">
        <section className="pt-4">
          <h1 className="max-w-2xl font-display text-3xl font-bold leading-tight text-white sm:text-5xl">
            Check your project before it goes on GitHub
          </h1>
          <p className="mt-4 max-w-xl text-slate-300">
            Pick a project folder. RepoReady looks for committed secrets, missing files and build problems, entirely inside your browser.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              onClick={() => input.current?.click()}
              disabled={busy}
              className="min-h-[44px] rounded-xl bg-cyan-400 px-5 font-semibold text-navy-950 shadow-lg shadow-cyan-500/20 transition hover:bg-cyan-300 active:scale-95 disabled:opacity-60"
            >
              {busy ? 'Scanning…' : 'Select project folder'}
            </button>
            <button
              onClick={() => run(buildSample(), SAMPLE_NAME)}
              className="min-h-[44px] rounded-xl border border-cyan-400/50 px-5 font-semibold text-cyan-200 transition hover:bg-cyan-400/10 active:scale-95"
            >
              Load demo project (with dummy secrets)
            </button>
            <button
              onClick={() => run(buildCleanSample(), CLEAN_NAME)}
              className="min-h-[44px] rounded-xl border border-cyan-400/50 px-5 font-semibold text-cyan-200 transition hover:bg-cyan-400/10 active:scale-95"
            >
              Load clean sample
            </button>
            <input
              ref={input}
              type="file"
              className="hidden"
              onChange={onPick}
              aria-label="Select project folder"
              {...({ webkitdirectory: '', directory: '', multiple: true } as object)}
            />
          </div>
          {error && <p role="alert" className="mt-3 text-red-300">{error}</p>}
        </section>

        <aside role="note" className="rounded-2xl border border-amber-300/40 bg-amber-300/10 p-4 sm:p-5">
          <p className="font-display font-semibold text-amber-200">This is a screening tool, not a security audit</p>
          <p className="mt-1 text-sm text-amber-50/90">
            RepoReady uses simple pattern checks and will miss some secrets and report some false alarms. A clean result does not mean your project is safe. Files never leave your device, and secret values are never displayed or exported.
          </p>
        </aside>

        {!report && !busy && (
          <section className="rounded-2xl border border-dashed border-navy-700 p-8 text-center text-slate-400">
            No project loaded yet. Select a folder, or load the sample to see how results look.
          </section>
        )}

        {report && (
          <section aria-live="polite" className="space-y-5">
            <div className="rounded-2xl border border-navy-700 bg-navy-800/60 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="break-all font-display text-xl font-semibold text-white">{name}</h2>
                  <p className="text-sm text-slate-400">
                    {report.scanned} files scanned · {report.skippedDeps} dependency/build files ignored · {report.skippedLarge} oversized skipped
                  </p>
                </div>
                <button
                  onClick={download}
                  className="min-h-[44px] rounded-xl bg-cyan-400 px-4 font-semibold text-navy-950 transition hover:bg-cyan-300 active:scale-95"
                >
                  Download redacted checklist
                </button>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
                <button
                  onClick={() => setFilter('all')}
                  aria-pressed={filter === 'all'}
                  className={`min-h-[44px] rounded-xl px-3 py-2 text-left text-sm ring-1 transition ${filter === 'all' ? 'bg-cyan-400/20 ring-cyan-300' : 'ring-navy-700 hover:bg-navy-700/50'}`}
                >
                  <span className="block text-lg font-semibold text-white">{report.findings.length}</span>All
                </button>
                {SEVERITIES.map((s) => (
                  <button
                    key={s}
                    onClick={() => setFilter(s)}
                    aria-pressed={filter === s}
                    className={`min-h-[44px] rounded-xl px-3 py-2 text-left text-sm ring-1 transition ${filter === s ? 'bg-cyan-400/20 ring-cyan-300' : 'ring-navy-700 hover:bg-navy-700/50'}`}
                  >
                    <span className="block text-lg font-semibold text-white">{counts[s]}</span>{SEV_STYLE[s].label}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-sm text-slate-400">{done.size} of {report.findings.length} marked as fixed</p>
            </div>

            {report.findings.length === 0 && (
              <div className="rounded-2xl border border-emerald-400/40 bg-emerald-400/10 p-5 text-emerald-100">
                No issues found by the built-in checks. Still review your project by hand before publishing.
              </div>
            )}

            {SEVERITIES.filter((s) => filter === 'all' || filter === s).map((s) => {
              const group = report.findings.filter((f) => f.severity === s);
              if (!group.length) return null;
              return (
                <div key={s} className="space-y-3">
                  <h3 className="flex items-center gap-2 font-display text-lg font-semibold text-white">
                    <span className={`h-3 w-3 rounded-full ${SEV_STYLE[s].bar}`} aria-hidden="true" />
                    {SEV_STYLE[s].label} ({group.length})
                  </h3>
                  {group.map((f) => (
                    <article key={f.id} className={`rounded-2xl border border-navy-700 bg-navy-800/60 p-4 sm:p-5 ${done.has(f.id) ? 'opacity-60' : ''}`}>
                      <label className="flex min-h-[44px] cursor-pointer items-start gap-3">
                        <input
                          type="checkbox"
                          checked={done.has(f.id)}
                          onChange={() => toggle(f.id)}
                          className="mt-1.5 h-5 w-5 accent-cyan-400"
                        />
                        <span>
                          <span className={`mr-2 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${SEV_STYLE[f.severity].chip}`}>
                            {SEV_STYLE[f.severity].label}
                          </span>
                          <span className={`font-semibold text-white ${done.has(f.id) ? 'line-through' : ''}`}>{f.title}</span>
                        </span>
                      </label>
                      <div className="space-y-2 pl-8 text-sm">
                        <p className="text-slate-300">{f.why}</p>
                        <p className="text-cyan-100"><strong className="font-semibold">How to fix: </strong>{f.fix}</p>
                        <ul className="space-y-1">
                          {f.locations.map((l) => (
                            <li key={l.path} className="break-all rounded-lg bg-navy-950/70 px-3 py-1.5 font-mono text-xs text-slate-300">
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

      <footer className="border-t border-navy-800 px-4 py-6 text-center text-sm text-slate-500">
        Runs locally in your browser. No uploads, no accounts, no tracking.
      </footer>
    </div>
  );
}