import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { analyze, IGNORED_DIRS, toMarkdown, SEVERITIES, type Finding, type ProjectFile, type Report, type Severity } from './lib/analyzer';
import { discoverFolderFiles, scanFolderFiles, writeFolderTextFile, type FolderDirectoryHandleLike, type FolderFileHandleLike } from './lib/folder-scan';
import { createZipWithTextChanges, readProjectZip, type ScanProgress } from './lib/zip-import';

const SEV_STYLE: Record<Severity, { chip: string; bar: string }> = {
  critical: { chip: 'bg-red-500/15 text-red-300 ring-red-400/40', bar: 'bg-red-400' },
  high: { chip: 'bg-orange-500/15 text-orange-300 ring-orange-400/40', bar: 'bg-orange-400' },
  medium: { chip: 'bg-amber-400/15 text-amber-200 ring-amber-300/40', bar: 'bg-amber-300' },
  low: { chip: 'bg-sky-400/15 text-sky-200 ring-sky-300/40', bar: 'bg-sky-300' },
};

interface SourceState {
  kind: 'folder' | 'zip';
  name: string;
  files: ProjectFile[];
  zipFile?: File;
  handles?: Map<string, FolderFileHandleLike>;
  directoryHandle?: FolderDirectoryHandleLike;
  webkitFallback?: boolean;
}

interface Comparison {
  previousIds: Set<string>;
  currentIds: Set<string>;
  previousFindings: Finding[];
}

interface CompletedScan {
  elapsedMs: number;
  discovered: number;
  fullyScanned: number;
  excludedUnreadable: number;
  bytesExamined: number;
}

const findingLocations = (finding: Finding) => finding.locations.map((location) => `${location.path}${location.lines?.length ? `:${location.lines.join(',')}` : ''}`).join(', ');

const safeGitignoreChange = (finding: Finding, files: ProjectFile[]): { path: string; content: string; description: string } | null => {
  const current = files.find((file) => file.path === '.gitignore')?.content ?? '';
  const lines = current.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const additions: string[] = [];
  if (finding.id === 'no-gitignore') {
    additions.push('.env', '.env.*', '!.env.example', 'node_modules/', 'dist/', 'build/');
  } else if (finding.id === 'gitignore-env') {
    if (!lines.some((line) => /^\/?.env(?:\*|\.\*)?$/.test(line))) additions.push('.env', '.env.*', '!.env.example');
  } else if (finding.id === 'gitignore-deps') {
    if (!lines.some((line) => /^\/?node_modules\/?.*$/.test(line))) additions.push('node_modules/');
  } else return null;

  const separator = current && !current.endsWith('\n') ? '\n' : '';
  const uniqueAdditions = additions.filter((line) => !lines.includes(line));
  if (!uniqueAdditions.length) return null;
  return {
    path: '.gitignore',
    content: `${current}${separator}${uniqueAdditions.join('\n')}\n`,
    description: `Append ${uniqueAdditions.join(', ')} to .gitignore. No unrelated lines or files are changed.`,
  };
};

export default function ScanningApp() {
  const [report, setReport] = useState<Report | null>(null);
  const [source, setSource] = useState<SourceState | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState('');
  const [deepDependencies, setDeepDependencies] = useState(false);
  const [progress, setProgress] = useState<ScanProgress>({ phase: 'discovering', currentFile: '', processedFiles: 0, totalFiles: 0, processedBytes: 0, totalBytes: 0 });
  const [elapsed, setElapsed] = useState(0);
  const [filter, setFilter] = useState<Severity | 'all'>('all');
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [remediationMessage, setRemediationMessage] = useState('');
  const [zipCorrected, setZipCorrected] = useState<Blob | null>(null);
  const [completedScan, setCompletedScan] = useState<CompletedScan | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const progressRef = useRef<ScanProgress>(progress);
  const startRef = useRef(0);
  const folderInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => setElapsed(performance.now() - startRef.current), 250);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    progressRef.current = progress;
  }, [progress]);

  const percent = useMemo(() => {
    if (progress.phase === 'discovering') return 0;
    if (progress.phase === 'complete') return 100;
    if (progress.phase === 'analyzing') return 95;
    const filePercent = progress.totalFiles ? progress.processedFiles / progress.totalFiles : 0;
    if (progress.totalBytes > 0) {
      const bytePercent = progress.processedBytes / progress.totalBytes;
      return Math.max(15, Math.min(94, Math.round(15 + (filePercent * 0.35 + bytePercent * 0.65) * 79)));
    }
    return progress.totalFiles ? Math.max(15, Math.min(94, Math.round(15 + filePercent * 79))) : 15;
  }, [progress]);

  const finishScan = async (nextSource: SourceState, previous: Report | null = null): Promise<{ report: Report; source: SourceState }> => {
    setProgress((current) => ({ ...current, phase: 'analyzing', currentFile: 'Analyzing file contents', processedFiles: current.totalFiles, totalFiles: current.totalFiles }));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    throwIfAborted(abortRef.current?.signal);
    const nextReport = analyze(nextSource.files, { deepDependencies });
    if (previous) {
      const previousIds = new Set(previous.findings.map((finding) => finding.id));
      const currentIds = new Set(nextReport.findings.map((finding) => finding.id));
      setComparison({ previousIds, currentIds, previousFindings: previous.findings });
    } else setComparison(null);
    setSource(nextSource);
    setReport(nextReport);
    return { report: nextReport, source: nextSource };
  };

  function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw new DOMException('Scan cancelled.', 'AbortError');
  }

  const begin = () => {
    abortRef.current = new AbortController();
    startRef.current = performance.now();
    setElapsed(0);
    setBusy(true);
    setCancelled(false);
    setError('');
    setRemediationMessage('');
    setCompletedScan(null);
  };

  const end = (completed?: { report: Report; source: SourceState }) => {
    const elapsedMs = performance.now() - startRef.current;
    setBusy(false);
    setElapsed(elapsedMs);
    if (completed) {
      const finalProgress = progressRef.current;
      setProgress({
        phase: 'complete',
        currentFile: 'Scan complete',
        processedFiles: finalProgress.totalFiles,
        totalFiles: finalProgress.totalFiles,
        processedBytes: finalProgress.processedBytes,
        totalBytes: finalProgress.totalBytes,
      });
      setCompletedScan({
        elapsedMs,
        discovered: completed.report.totalFiles,
        fullyScanned: completed.report.scanned,
        excludedUnreadable: completed.report.metadataOnly + completed.report.unreadable + completed.report.skippedDeps,
        bytesExamined: finalProgress.processedBytes,
      });
    }
  };

  const pickDirectoryHandle = async () => {
    begin();
    try {
      const picker = (window as unknown as { showDirectoryPicker?: (options?: object) => Promise<FolderDirectoryHandleLike> }).showDirectoryPicker;
      if (!picker) {
        setError('Directory handle access is unsupported here. Use the folder fallback below.');
        end();
        return;
      }
      const root = await picker({ mode: 'read' });
      setName(root.name);
      const discovered = await discoverFolderFiles(root, abortRef.current?.signal, (count, current) =>
        setProgress({ phase: 'discovering', currentFile: current, processedFiles: count, totalFiles: count, processedBytes: 0, totalBytes: 0 }));
      setProgress({ phase: 'reading', currentFile: '', processedFiles: 0, totalFiles: discovered.length, processedBytes: 0, totalBytes: 0 });
      const result = await scanFolderFiles(discovered, { deepDependencies, signal: abortRef.current?.signal, onProgress: setProgress });
      const completed = await finishScan({ kind: 'folder', name: root.name, files: result.files, handles: result.handles, directoryHandle: root });
      end(completed);
    } catch (caught) {
      if (!(caught instanceof DOMException && caught.name === 'AbortError')) setError(caught instanceof Error ? caught.message : 'Could not read that folder.');
    } finally {
      if (abortRef.current?.signal.aborted) setBusy(false);
    }
  };

  const onFolderFallback = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!selected.length) return;
    begin();
    try {
      const root = (selected[0].webkitRelativePath || selected[0].name).split('/')[0];
      setName(root);
      const inputs = selected.map((file) => {
        const parts = (file.webkitRelativePath || file.name).split('/');
        return { path: parts.length > 1 ? parts.slice(1).join('/') : parts[0], file };
      });
      setProgress({ phase: 'discovering', currentFile: '', processedFiles: selected.length, totalFiles: selected.length, processedBytes: 0, totalBytes: 0 });
      const result = await scanFolderFiles(inputs, { deepDependencies, signal: abortRef.current?.signal, onProgress: setProgress });
      const completed = await finishScan({ kind: 'folder', name: root, files: result.files, webkitFallback: true });
      end(completed);
    } catch (caught) {
      if (!(caught instanceof DOMException && caught.name === 'AbortError')) setError(caught instanceof Error ? caught.message : 'Could not read that folder.');
    } finally {
      if (abortRef.current?.signal.aborted) setBusy(false);
    }
  };

  const chooseProjectFolder = () => {
    const picker = (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    if (typeof picker === 'function') {
      void pickDirectoryHandle();
      return;
    }

    const input = document.createElement('input');
    if ('webkitdirectory' in input) {
      folderInput.current?.click();
      return;
    }

    setError('This browser does not support local folder selection. Open a ZIP archive instead.');
  };

  const scanAnotherProject = () => {
    setReport(null);
    setSource(null);
    setComparison(null);
    setCompletedScan(null);
    setName('');
    chooseProjectFolder();
  };

  const scanZip = async (file: File, previous: Report | null = null) => {
    begin();
    try {
      setName(file.name.replace(/\.zip$/i, ''));
      setProgress({ phase: 'discovering', currentFile: file.name, processedFiles: 0, totalFiles: 0, processedBytes: 0, totalBytes: 0 });
      const files = await readProjectZip(file, { deepDependencies, signal: abortRef.current?.signal, onProgress: setProgress });
      setProgress((current) => ({ ...current, phase: 'analyzing', currentFile: 'Analyzing file contents', processedFiles: files.length, totalFiles: files.length }));
      const completed = await finishScan({ kind: 'zip', name: file.name.replace(/\.zip$/i, ''), files, zipFile: file }, previous);
      end(completed);
    } catch (caught) {
      if (!(caught instanceof DOMException && caught.name === 'AbortError')) setError(caught instanceof Error ? caught.message : 'Could not safely read this ZIP.');
    } finally {
      if (abortRef.current?.signal.aborted) setBusy(false);
    }
  };

  const onZip = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setError('Choose a ZIP archive ending in .zip.');
      return;
    }
    void scanZip(file);
  };

  const rescan = () => {
    if (!source) return;
    if (source.kind === 'zip' && source.zipFile) {
      void scanZip(source.zipFile, report);
      return;
    }
    if (source.directoryHandle) {
      const root = source.directoryHandle;
      void (async () => {
        begin();
        try {
          const discovered = await discoverFolderFiles(root, abortRef.current?.signal, (count, current) =>
            setProgress({ phase: 'discovering', currentFile: current, processedFiles: count, totalFiles: count, processedBytes: 0, totalBytes: 0 }));
          const result = await scanFolderFiles(discovered, { deepDependencies, signal: abortRef.current?.signal, onProgress: setProgress });
          const completed = await finishScan({ kind: 'folder', name: source.name, files: result.files, handles: result.handles, directoryHandle: root }, report);
          end(completed);
        } catch (caught) {
          if (!(caught instanceof DOMException && caught.name === 'AbortError')) setError(caught instanceof Error ? caught.message : 'Could not rescan that folder.');
        }
      })();
    } else if (source.webkitFallback) {
      setError('Firefox folder reselection is required. Choose project folder again and select the same folder; browser input cannot retain folder access for rescan.');
    }
  };

  const applyFolderFix = async (finding: Finding) => {
    if (!source?.directoryHandle || !source.handles) {
      setRemediationMessage('One-click folder fixes require retained folder access. Apply this change manually or scan a ZIP copy.');
      return;
    }
    const proposed = safeGitignoreChange(finding, source.files);
    if (!proposed) {
      setRemediationMessage('This finding needs a manual or reviewed change and is not a safe one-click fix.');
      return;
    }
    try {
      const handle = source.directoryHandle;
      const readPermission = await handle.queryPermission?.({ mode: 'read' });
      if (readPermission === 'denied') throw new Error('Read permission was denied.');
      const writePermission = await handle.queryPermission?.({ mode: 'readwrite' });
      if (writePermission !== 'granted') {
        const granted = await handle.requestPermission?.({ mode: 'readwrite' });
        if (granted !== 'granted') throw new Error('Writing was not approved. No files were changed.');
      }
      const gitignoreHandle = source.handles.get('.gitignore');
      if (finding.id === 'no-gitignore') {
        const created = await handle.getFileHandle('.gitignore', { create: true });
        await writeFolderTextFile(created, undefined, proposed.content);
      } else if (gitignoreHandle) {
        await writeFolderTextFile(gitignoreHandle, await gitignoreHandle.getFile(), proposed.content);
      } else throw new Error('.gitignore handle is unavailable. Rescan using the folder picker.');
      setRemediationMessage(`Reviewed change applied: ${proposed.description}`);
      rescan();
    } catch (caught) {
      setRemediationMessage(caught instanceof Error ? caught.message : 'No file was changed.');
    }
  };

  const applyZipFix = async (finding: Finding) => {
    if (!source?.zipFile) return;
    const proposed = safeGitignoreChange(finding, source.files);
    if (!proposed) {
      setRemediationMessage('This finding needs a manual or reviewed change and is not a safe one-click fix.');
      return;
    }
    try {
      const corrected = await createZipWithTextChanges(source.zipFile, new Map([[proposed.path, proposed.content]]));
      setZipCorrected(corrected);
      setRemediationMessage(`Reviewed in-memory change prepared: ${proposed.description} Rescan the corrected copy before download.`);
    } catch (caught) {
      setRemediationMessage(caught instanceof Error ? caught.message : 'Could not prepare a corrected ZIP.');
    }
  };

  const rescanCorrectedZip = () => {
    if (!zipCorrected) return;
    const file = new File([zipCorrected], `${source?.name ?? 'project'}-corrected.zip`, { type: 'application/zip' });
    void scanZip(file);
  };

  const downloadCorrectedZip = () => {
    if (!zipCorrected) return;
    const url = URL.createObjectURL(zipCorrected);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${source?.name ?? 'project'}-corrected.zip`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const counts = useMemo(() => {
    const c: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
    report?.findings.forEach((finding) => c[finding.severity]++);
    return c;
  }, [report]);

  const download = () => {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([toMarkdown(report, name)], { type: 'text/markdown' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'repoready-checklist.md';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const cancel = () => {
    setCancelled(true);
    abortRef.current?.abort();
  };

  const comparisonIds = comparison ? {
    resolved: [...comparison.previousIds].filter((id) => !comparison.currentIds.has(id)),
    remaining: [...comparison.previousIds].filter((id) => comparison.currentIds.has(id)),
    newIds: [...comparison.currentIds].filter((id) => !comparison.previousIds.has(id)),
  } : null;

  return (
    <div className="min-h-screen bg-gradient-to-b from-navy-950 via-navy-900 to-navy-950">
      <header className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-5">
        <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#0e2a47"/><path d="M9 17.5l5.5 5.5L25 11" fill="none" stroke="#22d3ee" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
        <span className="font-display text-xl font-semibold text-[#F8FAFC]">RepoReady</span>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 pb-16">
        <section className="pt-4">
          <h1 className="max-w-2xl font-display text-3xl font-bold text-[#F8FAFC] sm:text-5xl">Check your project before it goes on GitHub</h1>
          <p className="mt-4 max-w-2xl text-[#CBD5E1]">Select a local project folder or ZIP archive. RepoReady checks files locally for possible secrets, missing files and build problems.</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button onClick={chooseProjectFolder} disabled={busy} className="min-h-[44px] rounded-xl bg-cyan-400 px-5 font-semibold text-[#07111F] disabled:opacity-60">Choose project folder</button>
            <button onClick={() => zipInput.current?.click()} disabled={busy} className="min-h-[44px] rounded-xl border border-cyan-300 px-5 font-semibold text-[#E2E8F0] disabled:opacity-60">Open ZIP file</button>
            <input ref={folderInput} type="file" className="hidden" onChange={onFolderFallback} aria-label="Select project folder" {...({ webkitdirectory: '', directory: '', multiple: true } as object)} />
            <input ref={zipInput} type="file" accept=".zip,application/zip" className="hidden" onChange={onZip} aria-label="Open ZIP file" />
          </div>
          <details className="mt-3 max-w-2xl text-sm text-[#CBD5E1]">
            <summary className="cursor-pointer font-semibold text-[#CBD5E1]">Advanced options</summary>
            <label className="mt-3 flex items-start gap-2">
              <input type="checkbox" checked={deepDependencies} onChange={(event) => setDeepDependencies(event.target.checked)} />
              <span><strong className="text-[#F8FAFC]">Scan installed dependencies (advanced)</strong><br />Includes supported text files in dependency folders (for example node_modules, vendor, and similar installed-package directories). This can increase scan time and may produce package-generated findings.</span>
            </label>
          </details>
          {error && <p role="alert" className="mt-3 text-red-300">{error}</p>}
        </section>

        {busy && (
          <section aria-live="polite" className="rounded-2xl border border-cyan-300/30 bg-navy-800/70 p-5">
            <div className="flex items-start justify-between gap-3">
              <div><p className="font-display text-lg font-semibold text-[#F8FAFC]">{progress.phase === 'discovering' ? 'Discovering files' : progress.phase === 'reading' ? 'Reading files' : progress.phase === 'analyzing' ? 'Analyzing contents' : 'Complete'}</p><p className="mt-1 break-all text-sm text-[#CBD5E1]">{progress.currentFile || 'Preparing work'}</p></div>
              <button onClick={cancel} className="rounded-lg border border-slate-500 px-3 py-2 text-sm">Cancel</button>
            </div>
            <div className="mt-4 h-3 overflow-hidden rounded-full bg-navy-950"><div className="h-full bg-cyan-400 transition-[width]" style={{ width: `${percent}%` }} /></div>
            <div className="mt-2 flex flex-wrap justify-between gap-2 text-sm text-[#CBD5E1]"><span>{progress.phase === 'discovering' ? 'Discovery in progress' : `${percent}% · ${progress.processedFiles}/${progress.totalFiles || '—'} files`}</span><span>{(elapsed / 1000).toFixed(2)}s elapsed</span></div>
          </section>
        )}
        {cancelled && !busy && <p className="text-amber-200">Scan cancelled. No partial findings are shown.</p>}

        {completedScan && !busy && (
          <section className="rounded-2xl border border-emerald-300/30 bg-navy-800/60 p-5">
            <div className="flex items-center justify-between gap-3"><h2 className="font-display text-lg font-semibold text-[#F8FAFC]">Scan complete</h2><strong>100%</strong></div>
            <div className="mt-3 h-3 overflow-hidden rounded-full bg-navy-950"><div className="h-full w-full bg-emerald-400" /></div>
            <div className="mt-3 grid gap-2 text-sm text-[#CBD5E1] sm:grid-cols-3">
              <span>{(completedScan.elapsedMs / 1000).toFixed(2)}s elapsed</span>
              <span>{completedScan.discovered} files discovered</span>
              <span>{completedScan.fullyScanned} fully scanned</span>
              <span>{completedScan.excludedUnreadable} excluded or unreadable</span>
              <span>{completedScan.bytesExamined.toLocaleString()} bytes examined</span>
            </div>
          </section>
        )}

        <aside role="note" className="rounded-2xl border border-amber-300/40 bg-amber-300/10 p-5">
          <p className="font-display font-semibold text-[#F8FAFC]">This is a screening tool, not a security audit</p>
          <p className="mt-1 text-sm text-[#CBD5E1]">Processing stays local. Credentials are never shown or exported. Git history is not scanned.</p>
        </aside>

        {!report && !busy && <section className="rounded-2xl border border-dashed border-slate-500 p-8 text-center text-[#CBD5E1]"><p className="font-display text-lg font-semibold text-[#F8FAFC]">Ready when you are</p><p className="mt-1 text-sm">Select a folder or ZIP to see a real scan report.</p></section>}

        {report && source && !busy && (
          <section className="space-y-5">
            <div className="rounded-2xl border border-slate-500 bg-navy-800/60 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><p className="text-xs font-semibold uppercase tracking-widest text-cyan-300">Scan summary</p><h2 className="mt-1 break-all font-display text-xl font-semibold text-[#F8FAFC]">{name}</h2></div>
                <div className="flex gap-2">
                  <button onClick={rescan} disabled={source.kind === 'folder' && !source.directoryHandle && !source.webkitFallback} className="rounded-xl border border-cyan-300 px-4 py-2 font-semibold disabled:opacity-50">Rescan</button>
                  <button onClick={scanAnotherProject} className="rounded-xl border border-slate-500 px-4 py-2 font-semibold">Scan another project</button>
                </div>
              </div>
              <p className="mt-3 text-sm text-[#CBD5E1]">{report.totalFiles} selected · {report.scanned} fully scanned · {report.metadataOnly} metadata-only · {report.unreadable} unreadable · {report.skippedDeps} dependency/generated excluded.</p>
              {source.webkitFallback && navigator.userAgent.includes('Firefox') && <p className="mt-3 rounded-lg border border-amber-300/40 p-3 text-sm text-amber-100">Firefox cannot retain folder access for Rescan. Choose project folder again and reselect the same folder, or use a ZIP for repeatable rescans.</p>}
              <details className="mt-3 text-sm text-[#CBD5E1]"><summary className="cursor-pointer font-semibold text-[#F8FAFC]">File inventory and exclusions</summary><div className="mt-2 max-h-64 space-y-1 overflow-auto">{source.files.map((file) => <div key={file.path} className="break-all border-t border-slate-700 py-1"><strong>{file.path}</strong> · {file.scanState ?? 'metadata-only'} · {file.exclusionReason ?? 'Read successfully'}</div>)}</div></details>
            </div>

            <section>
              <h2 className="font-display text-xl font-semibold text-[#F8FAFC]">Findings</h2>
              <p className="mt-1 text-sm text-[#CBD5E1]">{report.findings.length} findings in this scan.</p>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">{(['all', ...SEVERITIES] as const).map((item) => <button key={item} onClick={() => setFilter(item)} className={`rounded-xl border px-3 py-2 text-left ${filter === item ? 'border-cyan-300 bg-cyan-300/10' : 'border-slate-600'}`}><strong className="block text-lg">{item === 'all' ? report.findings.length : counts[item]}</strong>{item === 'all' ? 'All' : item}</button>)}</div>
            </section>

            {comparison && comparisonIds && <section><h2 className="font-display text-xl font-semibold text-[#F8FAFC]">Verify corrections</h2><div className="mt-3 grid gap-3 sm:grid-cols-3"><div className="rounded-xl border border-emerald-300/30 p-4"><strong className="block text-2xl">{comparisonIds.resolved.length}</strong>Resolved</div><div className="rounded-xl border border-amber-300/30 p-4"><strong className="block text-2xl">{comparisonIds.remaining.length}</strong>Remaining</div><div className="rounded-xl border border-sky-300/30 p-4"><strong className="block text-2xl">{comparisonIds.newIds.length}</strong>New</div></div></section>}

            {remediationMessage && <p role="status" className="rounded-xl border border-cyan-300/30 bg-cyan-300/5 p-3 text-sm text-[#CBD5E1]">{remediationMessage}</p>}
            {source.kind === 'zip' && zipCorrected && <section><h2 className="font-display text-xl font-semibold text-[#F8FAFC]">Verify corrections</h2><p className="mt-1 text-sm text-[#CBD5E1]">Rescan the corrected copy to compare before and after findings, then download it if desired.</p><div className="mt-3 flex flex-wrap gap-2"><button onClick={rescanCorrectedZip} className="rounded-xl bg-cyan-400 px-4 py-2 font-semibold text-navy-950">Rescan corrected ZIP</button><button onClick={downloadCorrectedZip} className="rounded-xl border border-cyan-300 px-4 py-2">Download corrected ZIP</button></div></section>}

            <h2 className="font-display text-xl font-semibold">Review fixes</h2>
            {(filter === 'all' ? report.findings : report.findings.filter((finding) => finding.severity === filter)).map((finding) => {
              const proposed = safeGitignoreChange(finding, source.files);
              return <article key={finding.id} className="rounded-2xl border border-slate-500 bg-navy-800/60 p-5">
                <div className="flex flex-wrap items-center gap-2"><span className={`rounded px-2 py-1 text-xs ring-1 ${SEV_STYLE[finding.severity].chip}`}>{finding.severity}</span><h4 className="font-semibold">{finding.title}</h4></div>
                <p className="mt-3 text-sm text-[#CBD5E1]"><strong>Exact issue:</strong> {finding.why}</p>
                <p className="mt-2 text-sm text-[#CBD5E1]"><strong>Affected file:</strong> {findingLocations(finding)}</p>
                <p className="mt-2 text-sm text-[#CBD5E1]"><strong>Correction:</strong> {finding.fix}</p>
                {proposed ? <div className="mt-3"><pre className="overflow-auto rounded-lg bg-navy-950 p-3 text-xs">{proposed.content}</pre><button onClick={() => source.kind === 'folder' ? void applyFolderFix(finding) : void applyZipFix(finding)} className="mt-3 rounded-xl bg-cyan-400 px-4 py-2 font-semibold text-navy-950">Review and prepare fix</button><p className="mt-2 text-xs text-[#CBD5E1]">Folder fixes require explicit write permission. ZIP fixes create an in-memory copy first.</p></div> : <p className="mt-3 text-sm text-amber-200">This change is not safe for one-click automation. Follow the manual instructions above; secrets are never deleted automatically.</p>}
              </article>;
            })}
          </section>
        )}
      </main>
      <footer className="border-t border-slate-700 px-4 py-6 text-center text-sm text-[#CBD5E1]">Runs locally in your browser. No uploads, no accounts, no tracking.</footer>
    </div>
  );
}
