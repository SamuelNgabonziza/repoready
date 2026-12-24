# RepoReady

A pre-publish checklist for students putting a project on GitHub. Pick a project folder (or load the built-in sample) and RepoReady screens it for common mistakes, then lets you download a redacted Markdown checklist.

**Everything runs locally in the browser.** RepoReady scans only the local files you select. It does not scan Git history or repository contents on GitHub. No files are uploaded, there is no backend, no login, and secret values are never shown, stored or exported. Only file paths and line numbers are reported.

## Important limitations

RepoReady is a **screening tool, not a complete security audit**.

- It uses pattern matching, so it misses secrets with unusual formats and may flag harmless values.
- It only reads text files up to 512 KB. Larger files and binaries are skipped.
- Dependency and build folders (`node_modules`, `.git`, `dist`, `build`, `.next`, `venv`, and similar) are ignored.
- It scans selected local files only, not Git history. A secret committed earlier stays exposed until you rotate it.
- A clean result does not mean your project is safe.

## What it checks

- `.env` files and private key files (`.pem`, `id_rsa`, ...)
- Credential-like values: AWS, GitHub, Stripe, Slack, Google keys, JWTs, private key blocks, database URLs with passwords, hard-coded `password`/`secret`/`token` assignments
- Missing README, `.gitignore`, LICENSE, `.env.example`
- `.gitignore` missing `.env` or `node_modules`
- `package.json` problems: invalid JSON, no build/dev script, no name, no lockfile; missing `tsconfig.json` for TypeScript

## Built-in samples

- **Demo project (with dummy secrets):** fake, non-working credentials that trigger the checks, so you can see a full report.
- **Clean sample:** a well-prepared project that should produce no findings, useful for verifying there are no false alarms.

## Privacy and redaction

Files are read with the browser File API and analysed in memory. Project files are not uploaded or persisted in browser storage. The analyzer records only the rule that matched, the file path and the line number. It never stores or exports the matched text. Rescan comparison retains only redacted findings and manual-review status in page memory.

## Tests

`npm test` covers detection of known secret formats, false positives (placeholders, environment-variable references, identifiers), redaction (no secret value in the report or the Markdown export), ignored dependency folders, oversized files and the clean sample.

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
```

Built with React, TypeScript, Vite and Tailwind CSS.