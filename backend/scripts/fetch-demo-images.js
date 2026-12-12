#!/usr/bin/env node
/**
 * Download real product photos from Wikimedia Commons for the demo
 * listings defined in demo-data.js.
 *
 * Output:
 *   public/auction-images/<slug>.<ext>   — verified image files
 *   public/auction-images/manifest.json  — attribution manifest
 *
 * Usage:  node scripts/fetch-demo-images.js [--force]
 * Safe to re-run; existing files are skipped unless --force.
 */

const fs = require('fs');
const path = require('path');
const { ITEMS } = require('./demo-data');

const OUT_DIR = path.join(__dirname, '../../public/auction-images');
const MANIFEST_PATH = path.join(OUT_DIR, 'manifest.json');
const API = 'https://commons.wikimedia.org/w/api.php';
const THUMB_WIDTH = 1600;
const MIN_BYTES = 15000;
const FREE_LICENSES = /public domain|cc0|cc by|cc-by|attribution/i;
const FORCE = process.argv.includes('--force');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function searchCommons(query, attempt = 0) {
  const url = `${API}?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=10&prop=imageinfo&iiprop=url%7Csize%7Cmime%7Cextmetadata&iiurlwidth=${THUMB_WIDTH}&format=json&formatversion=2`;
  const res = await fetch(url, { headers: { 'User-Agent': 'BidQuantumDemoSeed/1.0 (contact: demo)' } });
  if (res.status === 429 && attempt < 4) {
    await sleep(5000 * (attempt + 1));
    return searchCommons(query, attempt + 1);
  }
  if (!res.ok) throw new Error(`Commons API ${res.status}`);
  const data = await res.json();
  return data.query?.pages || [];
}

function pickBest(pages, query) {
  // Significant words from the search query used to score relevance.
  const keywords = query.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
  const scoreTitle = (title) => {
    const t = title.toLowerCase();
    return keywords.reduce((s, k) => s + (t.includes(k) ? 1 : 0), 0);
  };

  const candidates = pages
    .map((p) => {
      const ii = p.imageinfo?.[0];
      if (!ii?.thumburl) return null;
      if (!(ii.mime || '').startsWith('image/')) return null;
      const license = ii.extmetadata?.LicenseShortName?.value || '';
      const artist = ii.extmetadata?.Artist?.value || '';
      const licenseUrl = ii.extmetadata?.LicenseUrl?.value || '';
      const descUrl = ii.descriptionurl || '';
      const cleanArtist = artist.replace(/<[^>]*>/g, '').trim();
      return {
        title: p.title,
        thumburl: ii.thumburl,
        width: ii.width,
        height: ii.height,
        license,
        licenseUrl,
        artist: cleanArtist,
        pageUrl: descUrl,
        licenseOk: FREE_LICENSES.test(license) || /public domain/i.test(licenseUrl),
        landscape: (ii.width || 0) >= (ii.height || 0),
        score: scoreTitle(p.title)
      };
    })
    .filter(Boolean)
    .filter((c) => c.width >= 800 && c.licenseOk && c.score > 0);

  if (!candidates.length) return null;
  // Prefer keyword relevance, then landscape, then larger width.
  candidates.sort((a, b) =>
    (b.score - a.score) || (b.landscape - a.landscape) || (b.width - a.width));
  return candidates[0];
}

async function download(url, dest) {
  const res = await fetch(url, { headers: { 'User-Agent': 'BidQuantumDemoSeed/1.0 (demo data)' } });
  if (!res.ok) throw new Error(`download ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < MIN_BYTES) throw new Error(`too small (${buf.length} bytes)`);
  const ct = res.headers.get('content-type') || '';
  if (!ct.startsWith('image/')) throw new Error(`not an image (${ct})`);
  fs.writeFileSync(dest, buf);
  return buf.length;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const manifest = fs.existsSync(MANIFEST_PATH)
    ? JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
    : {};

  const results = { ok: [], skipped: [], failed: [] };

  for (const item of ITEMS) {
    const existing = manifest[item.slug];
    const ext = existing ? path.extname(existing.file) : '.jpg';
    const dest = path.join(OUT_DIR, `${item.slug}${ext}`);

    if (!FORCE && existing && fs.existsSync(dest)) {
      results.skipped.push(item.slug);
      continue;
    }

    let chosen = null;
    let lastErr = null;
    for (const q of item.imageQueries) {
      try {
        await sleep(1200); // be polite to the Commons API
        const pages = await searchCommons(q);
        const best = pickBest(pages, q);
        if (best) { chosen = { ...best, query: q }; break; }
      } catch (e) {
        lastErr = e;
      }
    }

    if (!chosen) {
      results.failed.push({ slug: item.slug, reason: lastErr?.message || 'no suitable image found' });
      console.log(`FAIL  ${item.slug}: ${lastErr?.message || 'no suitable image'}`);
      continue;
    }

    // Determine extension from content type / URL.
    let fileExt = '.jpg';
    if (/\.png(\?|$)/i.test(chosen.thumburl)) fileExt = '.png';
    else if (/\.webp(\?|$)/i.test(chosen.thumburl)) fileExt = '.webp';
    else if (/\.svg(\?|$)/i.test(chosen.thumburl)) fileExt = '.svg';
    else if (/\.tiff?(\?|$)/i.test(chosen.thumburl)) fileExt = '.tif';

    const finalDest = path.join(OUT_DIR, `${item.slug}${fileExt}`);
    try {
      const bytes = await download(chosen.thumburl, finalDest);
      // Remove stale files with different extensions.
      for (const e of ['.jpg', '.png', '.webp', '.svg', '.tif']) {
        const p = path.join(OUT_DIR, `${item.slug}${e}`);
        if (p !== finalDest && fs.existsSync(p)) fs.unlinkSync(p);
      }
      manifest[item.slug] = {
        slug: item.slug,
        title: item.title,
        file: `auction-images/${item.slug}${fileExt}`,
        width: chosen.width,
        height: chosen.height,
        bytes,
        sourceTitle: chosen.title,
        sourcePage: chosen.pageUrl,
        imageUrl: chosen.thumburl.split('?')[0],
        license: chosen.license,
        licenseUrl: chosen.licenseUrl,
        artist: chosen.artist,
        searchQuery: chosen.query
      };
      results.ok.push(item.slug);
      console.log(`OK    ${item.slug}  <-  ${chosen.title}  [${chosen.license}]`);
    } catch (e) {
      results.failed.push({ slug: item.slug, reason: e.message });
      console.log(`FAIL  ${item.slug}: ${e.message}`);
    }
  }

  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

  console.log(`\nDone. ok=${results.ok.length} skipped=${results.skipped.length} failed=${results.failed.length}`);
  if (results.failed.length) {
    console.log('Failed items:', results.failed.map((f) => f.slug).join(', '));
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
