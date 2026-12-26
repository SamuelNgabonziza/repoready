# Historical stale preview incident: 3b003b2

This record is historical evidence and is not evidence for any later candidate commit.

- Commit: `3b003b2240cb76702cd37f2808c680adfa2d7546`
- Preview deployment: `fc214460-cb30-49cd-8031-6813e08cdd88`
- Deployxa status/readiness observed: `SUCCESS`, 100/A
- Public preview URL: `https://feature-repoready-release-guard-repoready.deployxa.online`
- Public HTML referenced `index-CAuW-18z.js` and `index-CCEXO844.css`.
- Public JS SHA-256 observed: `11c789a6a18655bac9cbdac8319caf877396b46eecaef304d56d71fde534bf5c`
- Public CSS SHA-256 observed: `1048cf543ae1f6337d5e7597b78c679b4ff7edc9551351b593782f2cf6b5e12f`
- A later `3b003b2` build manifest referenced `index-C_4eV7KZ.js` and `index-C__LypNc.css`; asset names and hashes differed from the public preview.

The incident confirms that platform `SUCCESS` and readiness are insufficient evidence of served build integrity. Release Guard treats a confirmed served artifact mismatch as Blocked.

The exact cause (stale build artifact, preview URL mapping, edge/cache routing, or build-output activation) was not conclusively distinguishable with the read-only MCP logs available. This note must not be used to imply that later deployments share the incident’s artifact mismatch.
