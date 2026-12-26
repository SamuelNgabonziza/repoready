# RepoReady

A pre-publish checklist for students putting a project on GitHub. Pick a project folder (or load the built-in sample) and RepoReady screens it for common mistakes, then lets you download a redacted Markdown checklist.

**Everything runs locally in the browser.** RepoReady scans only the local files you select. It does not scan Git history or repository contents on GitHub. No files are uploaded, there is no backend, no login, and secret values are never shown, stored or exported. Only file paths and line numbers are reported.

## Important limitations

RepoReady is a **screening tool, not a complete security audit**.

- It uses pattern matching, so it misses secrets with unusual formats and may flag harmless values.
- Eligible source/config text is bounded to 8 MiB per file and 50 MiB of text per scan. Larger text files may remain metadata-only rather than fully scanned.
- Dependencies, build/cache and VCS folders are metadata-only unless dependency deep scan is explicitly enabled and supported text checks pass safety limits.
- It scans selected local files only, not Git history. A secret committed earlier stays exposed until you rotate it.
- A clean result does not mean your project is safe.

## What it checks

- `.env` files and private key files (`.pem`, `id_rsa`, ...)
- Credential-like values: AWS, GitHub, Stripe, Slack, Google keys, JWTs, private key blocks, database URLs with passwords, hard-coded `password`/`secret`/`token` assignments
- Missing README, `.gitignore`, LICENSE, `.env.example`
- `.gitignore` missing `.env` or `node_modules`
- `package.json` problems: invalid JSON, no build/dev script, no name, no lockfile; missing `tsconfig.json` for TypeScript

## Scanner and remediation

The main screen inventories every selected file and reports fully scanned, metadata-only and unreadable files with reasons. Folder fallback and ZIP input run locally with real discovery/read progress, elapsed time and cancellation. Supported text/source/config files above the former 512 KB limit are eligible up to 8 MiB per file and 50 MiB aggregate text. Binary detection, dependency/generated exclusions, unreadable files and ZIP safety limits are shown rather than claimed as scans.

Chromium browsers with directory-handle access can retain read access for Rescan and request write permission only when applying a reviewed folder fix. Unsupported browsers use an ordinary folder fallback. ZIP fixes are prepared as an in-memory copy, rescanned, and offered as a corrected ZIP download while unchanged entries are preserved; this is bounded and not intended for encrypted ZIPs or archives beyond the safety limits.

Safe `.gitignore` additions can be reviewed and applied. Secret deletion, lockfile creation and risky edits are never automated; those findings provide manual instructions. Before/after summaries distinguish resolved, remaining and new finding IDs.

## Built-in samples

- **Demo project (with dummy secrets):** fake, non-working credentials that trigger the checks, so you can see a full report.
- **Clean sample:** a well-prepared project that should produce no findings, useful for verifying there are no false alarms.

## Privacy and redaction

Files are read with the browser File API and analysed in memory. Project files are not uploaded or persisted in browser storage. The analyzer records only the rule that matched, the file path and the line number. It never stores or exports the matched text. Rescan comparison retains only redacted findings and manual-review status in page memory.

## Deployxa Release Guard

The browser scanner and `scan:repo` workflow remain unchanged. `release:verify` is a separate Node command for checking a tested commit against deployment evidence gathered through Deployxa's official MCP server. It does not deploy, change a project, call an undocumented REST endpoint, or read production configuration.

Official references:

- [Deployxa MCP Server setup, endpoint and tool overview](https://docs.deployxa.com/docs/mcp-server)
- [Deployxa CLI reference for documented status and deployment commands](https://docs.deployxa.com/docs/cli-ref-all)
- [Deployxa developers page](https://deployxa.com/developers)
- [VS Code MCP configuration and OAuth guidance](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)

The workspace MCP configuration at `.mcp.json` targets `https://mcp.deployxa.com/mcp` using OAuth. Its allowlist is limited to the read-only project, deployment listing/detail, readiness, logs, diagnosis, monitoring, and quota tools used here; it does not enable writes or dangerous operations. OAuth was completed and `deployxa_list_projects` verified the RepoReady project in its organization. Official tool and protocol details are in the [Deployxa MCP guide](https://docs.deployxa.com/docs/mcp-server).

The command runs `npm test` and `npm run build` before generating reports. It requires a clean Git worktree to record `HEAD` as the tested candidate commit. Deployment evidence is supplied as a local JSON file mapped from actual read-only Deployxa results; keep that file outside the repository and do not put raw logs or secrets in it. Example shape (replace every placeholder with observed evidence):

```json
{
	"deploymentId": "<observed deployment ID>",
	"deploymentStatus": "<observed status>",
	"deployedCommit": "<observed full revision, if exposed>",
	"readiness": "healthy",
	"diagnosticSummary": "<short redacted summary, not raw logs>",
	"deploymentUrl": "https://<observed deployment URL>"
}
```

Run from the repository root:

```bash
npm run release:verify -- --evidence ../deployxa-evidence.json
```

Reports are written to `artifacts/release-guard/release-guard.md` and `artifacts/release-guard/release-guard.json`. The candidate commit comes from the clean local `HEAD`; the deployment ID, status, readiness, deployed revision, optional URL, and short diagnostic summary come from the evidence file. Common credential patterns are redacted and summary text is capped at 500 characters. Do not supply raw logs: redaction is defense in depth, not a complete secret detector.

`Ready` requires a successful recognized terminal status, healthy readiness, a deployment ID, a non-empty diagnostic summary, an exposed deployed revision matching the tested commit, and matching decoded JS/CSS served-asset hashes. `Blocked` means an explicit failure/unhealthy result, revision mismatch or confirmed artifact mismatch. Missing, unrecognized, or unavailable required evidence is `Not verified`. Monitoring telemetry is reported separately and is never inferred from successful deployment health. Ready exits 0; Blocked and Not verified exit nonzero.

### Observed Deployxa evidence (2026-12-26)

- Project: `repoready`, project ID `3fea62ce-679d-4c2d-9374-dad9dcaf2dcd`, connected to `main`.
- Active deployment: `f585144d-525c-4030-98cb-11b6bea1207c`, status `SUCCESS`, [live URL](https://repoready.deployxa.online).
- Deployed revision: `3e91a7e1cf755d3dbc04faf07b4166b703ae6932` (`Fix development dependency advisories`). At the initial evidence capture the feature branch had uncommitted changes, so the tested candidate SHA was unavailable and the report correctly remained **Not verified**. The reviewed branch was subsequently committed as `5715e18` and pushed; production remains on its original revision, so it is not the feature-branch deployment.
- Readiness tool returned 100/A with all listed checks passing. Deployment logs reported `HEALTHY_SUCCESS` and successful health checks; the container was running. Monitoring separately returned `telemetryAvailable: false`, so ongoing monitoring telemetry is unavailable.
- Existing failed deployment `40aa98d9-3883-47eb-aaed-42a80dad84fa` was diagnosed as a BuildKit timeout during image export. This historical failure is not the active deployment.
- Free plan quota: 1 of 3 projects used, 2 project slots available. Preview deployments are enabled on the existing project. Shared CPU, 512 MB per-container memory and a single concurrent build remain plan limits; available project slots do not guarantee spare compute.
- The run wrote the actual telemetry to ignored local files under `artifacts/release-guard/`; see the [Markdown report](artifacts/release-guard/release-guard.md) and [JSON report](artifacts/release-guard/release-guard.json). Raw log content and credentials are not included.

Staging proposal: create a separate staging project linked to `feature/repoready-release-guard`. Two free project slots are currently available, but shared compute limits apply. The read-only MCP cannot create projects, so no standalone `repoready-staging` project exists. Pushing the branch triggered an automatic preview deployment on the existing `repoready` project (`isPreview: true`); that preview is not a separate staging project or a production promotion. Create the requested project through the Deployxa dashboard. No project configuration was changed and no production deployment or rollback occurred.

Generated reports are local artifacts and ignored by Git. The automatic feature preview does not alter the configured production branch (`main`) or promote the preview.

## Tests

`npm test` covers detection of known secret formats, false positives (placeholders, environment-variable references, identifiers), redaction (no secret value in the report or the Markdown export), ignored dependency folders, oversized files, the clean sample, release report success/failure/mismatch/unavailable telemetry, folder inventory, and ZIP correction/rescan. Browser pointer/OS automation is not bundled; local folder/ZIP demonstrations run through the test suite and the local page-load smoke check.

## Publish to GitHub

```bash
git init && git add . && git commit -m "RepoReady"
git branch -M main
git remote add origin https://github.com/<you>/repoready.git
git push -u origin main
```

## Run it

```bash
npm install
npm run dev     # start the app
npm test        # run analyzer tests (Node 22+)
npm run build   # type-check and build
npm run release:verify -- --evidence ../deployxa-evidence.json --verify-url # test, build, manifest and public served-asset verification
```

Built with React, TypeScript, Vite and Tailwind CSS.