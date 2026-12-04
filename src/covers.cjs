const path = require('node:path');
const { PassThrough } = require('node:stream');
const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');

const archiveOrigin = 'https://epub.invalid';
const imageTypes = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'],
  ['.avif', 'image/avif'], ['.bmp', 'image/bmp']
]);

function archivePath(href, base = '') {
  if (!href) return null;
  try {
    const url = new URL(href, `${archiveOrigin}/${base.split('/').map(encodeURIComponent).join('/')}`);
    return url.origin === archiveOrigin ? decodeURIComponent(url.pathname.slice(1)) : null;
  } catch {
    return null;
  }
}

async function readEntry(zip, name, limit) {
  const entry = name && zip.file(name);
  if (!entry) return null;
  const source = entry.nodeStream();
  const stream = new PassThrough();
  source.on('error', error => stream.destroy(error));
  source.pipe(stream);
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > limit) return null;
      chunks.push(chunk);
    }
  } finally {
    source.unpipe(stream);
    source.pause();
  }
  return Buffer.concat(chunks, size);
}

async function readXml(zip, name) {
  const data = await readEntry(zip, name, 4 * 1024 * 1024);
  if (!data) return null;
  const encoding = data[0] === 0xfe && data[1] === 0xff ? 'utf-16be'
    : data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : 'utf-8';
  return new DOMParser({ errorHandler() {} }).parseFromString(new TextDecoder(encoding).decode(data), 'application/xml');
}

function elements(document, name) {
  return Array.from(document?.getElementsByTagNameNS('*', name) || []);
}

async function readImage(zip, name, mediaType) {
  if (!name) return null;
  const type = mediaType || imageTypes.get(path.posix.extname(name).toLowerCase());
  if (![...imageTypes.values()].includes(type)) return null;
  const data = await readEntry(zip, name, 8 * 1024 * 1024);
  return data?.length ? { type, data } : null;
}

async function readEpubCover(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const container = await readXml(zip, 'META-INF/container.xml');
  const rootfiles = elements(container, 'rootfile');
  const rootfile = rootfiles.find(item => item.getAttribute('media-type') === 'application/oebps-package+xml') || rootfiles[0];
  const packagePath = archivePath(rootfile?.getAttribute('full-path'));
  const opf = await readXml(zip, packagePath);
  const manifest = elements(opf, 'item');
  const epub2Id = elements(opf, 'meta').find(meta => meta.getAttribute('name') === 'cover')?.getAttribute('content');
  const cover = manifest.find(item => item.getAttribute('properties').split(/\s+/).includes('cover-image'))
    || (epub2Id && manifest.find(item => item.getAttribute('id') === epub2Id));
  if (cover) {
    const image = await readImage(zip, archivePath(cover.getAttribute('href'), packagePath), cover.getAttribute('media-type'));
    if (image) return image;
  }

  const reference = elements(opf, 'reference').find(item => item.getAttribute('type') === 'cover');
  const guidePath = archivePath(reference?.getAttribute('href'), packagePath);
  const guideImage = await readImage(zip, guidePath);
  if (guideImage || !guidePath) return guideImage;
  const page = await readXml(zip, guidePath);
  const image = elements(page, 'img')[0] || elements(page, 'image')[0];
  const href = image && (image.getAttribute('src') || image.getAttribute('href') || image.getAttribute('xlink:href'));
  return readImage(zip, archivePath(href, guidePath));
}

module.exports = { readEpubCover };
