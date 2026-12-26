import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface ManifestEntry { path: string; sha256: string }

const MAX_ASSET_BYTES = 5 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function boundedFetch(url: URL, timeoutMs = 10_000): Promise<{ bytes: Uint8Array; type: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'error', cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTPS request failed (${response.status})`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_RESPONSE_BYTES) throw new Error('HTTPS response exceeds 10 MiB bound');
    return { bytes, type: response.headers.get('content-type') ?? '' };
  } finally {
    clearTimeout(timer);
  }
}

export function referencedAssets(html: string): string[] {
  const assets = new Set<string>();
  const reference = /(?:src|href)=["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = reference.exec(html))) {
    const value = match[1];
    if (/\.(?:js|mjs|css)(?:$|[?#])/i.test(value) && !/^https?:\/\//i.test(value)) assets.add(value);
  }
  return [...assets];
}

export async function expectedAssetManifest(distDirectory = 'dist'): Promise<{ html: string; assets: ManifestEntry[] }> {
  const absolute = resolve(distDirectory);
  const html = await readFile(resolve(absolute, 'index.html'), 'utf8');
  const assets: ManifestEntry[] = [];
  for (const reference of referencedAssets(html)) {
    const relative = reference.replace(/^\//, '').split('?')[0].split('#')[0];
    if (!/^(?:assets\/[^/]+\.(?:js|mjs|css))$/i.test(relative)) continue;
    const bytes = new Uint8Array(await readFile(resolve(absolute, relative)));
    if (bytes.length > MAX_ASSET_BYTES) throw new Error(`Built asset exceeds 5 MiB bound: ${relative}`);
    assets.push({ path: `/${relative}`, sha256: sha256(bytes) });
  }
  return { html, assets };
}

export async function verifyPublicAssets(deploymentUrl: string, distDirectory = 'dist'): Promise<{ status: 'match' | 'mismatch' | 'unavailable'; expected: ManifestEntry[]; served: ManifestEntry[]; reason?: string }> {
  const expectedManifest = await expectedAssetManifest(distDirectory);
  let deployment: URL;
  try {
    deployment = new URL(deploymentUrl);
  } catch {
    return { status: 'unavailable', expected: expectedManifest.assets, served: [], reason: 'Deployment URL is invalid.' };
  }
  if (deployment.protocol !== 'https:' || deployment.username || deployment.password) {
    return { status: 'unavailable', expected: expectedManifest.assets, served: [], reason: 'Only credential-free HTTPS deployment URLs are supported.' };
  }

  try {
    const htmlResponse = await boundedFetch(deployment);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const servedHtml = decoder.decode(htmlResponse.bytes);
    const references = referencedAssets(servedHtml);
    const served: ManifestEntry[] = [];
    for (const reference of references) {
      const assetUrl = new URL(reference, deployment);
      if (assetUrl.origin !== deployment.origin || assetUrl.protocol !== 'https:' || assetUrl.username || assetUrl.password) {
        return { status: 'unavailable', expected: expectedManifest.assets, served, reason: 'Served HTML references a cross-origin or unsafe asset.' };
      }
      const asset = await boundedFetch(assetUrl);
      if (asset.bytes.length > MAX_ASSET_BYTES) {
        return { status: 'unavailable', expected: expectedManifest.assets, served, reason: `Served asset exceeds 5 MiB bound: ${assetUrl.pathname}` };
      }
      served.push({ path: assetUrl.pathname, sha256: sha256(asset.bytes) });
    }

    const expectedByPath = new Map(expectedManifest.assets.map((entry) => [entry.path, entry.sha256]));
    const servedByPath = new Map(served.map((entry) => [entry.path, entry.sha256]));
    const complete = expectedByPath.size > 0 && expectedByPath.size === servedByPath.size
      && [...expectedByPath].every(([path, hash]) => servedByPath.get(path) === hash);
    if (complete) return { status: 'match', expected: expectedManifest.assets, served };
    return { status: 'mismatch', expected: expectedManifest.assets, served, reason: 'Served HTML asset names or decoded SHA-256 hashes differ from the built manifest.' };
  } catch (error) {
    return { status: 'unavailable', expected: expectedManifest.assets, served: [], reason: error instanceof Error ? error.message : 'Public asset verification failed.' };
  }
}
