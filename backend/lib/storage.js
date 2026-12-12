const crypto = require('crypto');
const path = require('path');
const fs = require('fs').promises;
const fsSync = require('fs');

// Object storage abstraction.
//
// Two backends, chosen by environment:
//   - Vercel Blob  when BLOB_READ_WRITE_TOKEN is set (production on Vercel)
//   - Local disk   otherwise (development; UPLOADS_DIR, default ./uploads)
//
// Public objects are served from /uploads/<bucket>/<name> (local) or the
// Blob public URL. Private objects (verification docs) are only reachable
// through the authenticated /api/files/:bucket/:name endpoint.

const BUCKETS = {
  ITEM_IMAGES: 'item-images',
  PROFILE_PICTURES: 'profile-pictures',
  VERIFICATION_DOCS: 'verification-documents'
};

const EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'application/pdf': '.pdf'
};

const allowedImageTypes = /jpeg|jpg|png|gif|webp/;
const allowedDocTypes = /jpeg|jpg|png|gif|pdf/;

const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads');
const PUBLIC_BASE = process.env.UPLOADS_PUBLIC_BASE || '/uploads';
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;

const useBlob = () => Boolean(BLOB_TOKEN);

// Validate an uploaded file (multer memory storage => req.file.buffer).
const validateFile = (file, { imagesOnly = true } = {}) => {
  if (!file || !file.buffer) return { ok: false, error: 'No file uploaded' };
  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();
  const typeOk = imagesOnly ? allowedImageTypes : allowedDocTypes;
  if (!typeOk.test(ext) || !typeOk.test(mime)) {
    return { ok: false, error: imagesOnly ? 'Only image files are allowed' : 'Only JPEG, PNG, GIF and PDF files are allowed' };
  }
  return { ok: true };
};

// Sanitize + uniquify an object name inside a bucket.
const objectName = (prefix, originalName, mime) => {
  const ext = EXT_BY_MIME[mime] || path.extname(originalName || '') || '';
  return `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
};

// Upload a buffer. Returns { path, publicUrl }.
// `name` may contain slashes (e.g. "<userId>/doc-...png").
const uploadBuffer = async (bucket, name, buffer, mime, { public: isPublic = true, upsert = false } = {}) => {
  if (useBlob()) {
    const { put } = require('@vercel/blob');
    const blob = await put(`${bucket}/${name}`, buffer, {
      access: isPublic ? 'public' : 'private',
      contentType: mime,
      addRandomSuffix: false,
      allowOverwrite: upsert
    });
    return { path: name, publicUrl: isPublic ? blob.url : null };
  }

  // Local disk backend.
  const safeName = name.replace(/\.\./g, '').replace(/^\/+/, '');
  const dir = path.join(UPLOADS_DIR, bucket);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, safeName), buffer);
  const publicUrl = isPublic ? `${PUBLIC_BASE}/${bucket}/${safeName}` : null;
  return { path: safeName, publicUrl };
};

// Resolve a stored object to bytes for the authenticated file endpoint.
const readObject = async (bucket, name) => {
  if (useBlob()) {
    const { get } = require('@vercel/blob');
    const result = await get(`${bucket}/${name}`, { access: 'private' });
    if (!result?.stream) return null;
    const chunks = [];
    for await (const chunk of result.stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  const safeName = String(name).replace(/\.\./g, '').replace(/^\/+/, '');
  try {
    return await fs.readFile(path.join(UPLOADS_DIR, bucket, safeName));
  } catch {
    return null;
  }
};

const remove = async (bucket, paths) => {
  if (!paths?.length) return;
  if (useBlob()) {
    const { del } = require('@vercel/blob');
    await del(paths.map((p) => `${bucket}/${p}`));
    return;
  }
  await Promise.all(paths.map((p) =>
    fs.unlink(path.join(UPLOADS_DIR, bucket, String(p).replace(/\.\./g, ''))).catch(() => {})
  ));
};

// MIME lookup for the file-serving endpoint.
const mimeFor = (name) => EXT_BY_MIME[path.extname(name).toLowerCase()] === '.pdf'
  ? 'application/pdf'
  : `image/${path.extname(name).slice(1) || 'png'}`;

module.exports = { BUCKETS, validateFile, objectName, uploadBuffer, readObject, remove, mimeFor, useBlob, UPLOADS_DIR };
