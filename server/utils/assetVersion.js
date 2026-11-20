import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const ASSET_EXTENSIONS = new Set(['.js', '.css', '.html']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'shots', 'docs']);

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries.sort()) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) walk(full, out);
    else if (ASSET_EXTENSIONS.has(extname(name))) out.push(full);
  }
  return out;
}

let cached = null;

/**
 * A short token derived from the bytes of every client asset.
 *
 * The app ships unbundled: one stylesheet, one module graph, no build step, so
 * filenames never change between deploys. That makes browsers happy to reuse an
 * old `app.css` or `pages/auth.js` long after the server has new ones — which is
 * exactly how a redesign can be live on disk and invisible in the browser.
 *
 * Computing the token on the server means it can never drift from the files the
 * way a hand-maintained `?v=3` string does.
 */
export function assetVersion(clientDir) {
  if (cached) return cached;
  const hash = createHash('sha256');
  for (const file of walk(clientDir)) {
    hash.update(file);
    try {
      hash.update(readFileSync(file));
    } catch {
      /* a file being written mid-hash is not worth failing a page load over */
    }
  }
  cached = hash.digest('hex').slice(0, 10);
  return cached;
}

/** Rewrite `/styles/app.css` -> `/styles/app.css?v=<token>` in the served HTML. */
export function withAssetVersion(html, version) {
  return html
    .replace(/(href="\/styles\/[^"?]+\.css)(\?[^"]*)?"/g, `$1?v=${version}"`)
    .replace(/(src="\/js\/[^"?]+\.js)(\?[^"]*)?"/g, `$1?v=${version}"`);
}
