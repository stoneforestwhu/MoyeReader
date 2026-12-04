const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { readEpubCover } = require('./covers.cjs');

let win;
let store = { settings: {}, shelf: [], folders: [], books: {} };
let savedShelf = false;
let pendingFile = process.argv.find(arg => arg.toLowerCase().endsWith('.epub'));
let writeQueue = Promise.resolve();
let coverQueue = Promise.resolve();
const root = path.join(__dirname, '..');
const appUrl = pathToFileURL(path.join(root, 'dist', 'index.html')).href;
const demoPath = path.join(root, 'assets', '山海之间.epub');
const opened = new Map();

app.setName('墨页');
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv) => {
    const file = argv.find(arg => arg.toLowerCase().endsWith('.epub'));
    if (file && win) win.webContents.send('book:external', file);
    win?.show();
    win?.focus();
  });
  app.whenReady().then(start);
}

function updateStore(change) {
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    const next = change(store);
    const target = path.join(app.getPath('userData'), 'reader-state.json');
    const temp = target + '.tmp';
    await fs.writeFile(temp, JSON.stringify(next), 'utf8');
    await fs.rename(temp, target);
    store = next;
    savedShelf = true;
  });
  return writeQueue;
}

function trusted(event) {
  if (event.sender !== win?.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== appUrl) {
    throw new Error('请求来源无效');
  }
}

function handle(name, fn) {
  ipcMain.handle(name, async (event, ...args) => {
    trusted(event);
    return fn(...args);
  });
}

async function readBook(file) {
  if (typeof file !== 'string' || path.extname(file).toLowerCase() !== '.epub') throw new Error('请选择 .epub 格式的电子书');
  const stat = await fs.stat(file).catch(() => { throw new Error('文件已移动或无法访问，请重新打开'); });
  if (!stat.isFile()) throw new Error('这不是一个有效的 EPUB 文件');
  if (stat.size > 200 * 1024 * 1024) throw new Error('当前版本支持 200 MB 以内的 EPUB 文件');
  const data = await fs.readFile(file);
  if (data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) throw new Error('文件内容不是有效的 EPUB 压缩包');
  const id = crypto.createHash('sha256').update(data).digest('hex');
  return { id, data };
}

async function loadBook(file, expectedId) {
  const { id, data } = await readBook(file);
  file = path.resolve(file);
  const isDemo = file === demoPath;
  const oldDemo = isDemo && store.shelf.find(entry => entry.isDemo);
  if (expectedId && id !== expectedId && oldDemo?.id !== expectedId) throw new Error('原文件内容已更改，请通过“打开书籍”重新选择');
  opened.set(id, file);
  return { id, bytes: new Uint8Array(data), name: path.basename(file, '.epub'), isDemo, state: store.books[id] || store.books[oldDemo?.id] || {} };
}

const shelfPath = entry => entry.isDemo ? demoPath : entry.path;
const recentBooks = () => store.shelf.slice(0, 12);

function moveToFolder(entries, bookId, folderId) {
  const book = entries.find(entry => entry.id === bookId);
  if (!book) throw new Error('书籍已从书架删除');
  if ((book.folderId ?? null) === folderId) return entries;
  let folderOrder = null;
  if (folderId !== null) {
    const latest = entries.reduce((max, entry) => entry.folderId === folderId ? Math.max(max, entry.folderOrder ?? 0) : max, 0);
    folderOrder = latest + 1;
  }
  return entries.map(entry => entry.id === bookId ? { ...entry, folderId, folderOrder } : entry);
}

async function shelfCover(id) {
  const entry = store.shelf.find(item => item.id === id);
  if (!entry || !/^[a-f0-9]{64}$/.test(id)) return null;
  const directory = path.join(app.getPath('userData'), 'covers');
  const cache = path.join(directory, `${id}.txt`);
  const cached = await fs.readFile(cache, 'utf8').catch(() => undefined);
  if (cached !== undefined) return cached || null;
  const source = await readBook(shelfPath(entry));
  if (source.id !== id) return null;
  const cover = await readEpubCover(source.data);
  let url = '';
  if (cover) {
    let { type, data } = cover;
    if (type === 'image/jpeg' || type === 'image/png') {
      const image = nativeImage.createFromBuffer(data);
      if (image.isEmpty()) return null;
      const { width, height } = image.getSize();
      const scale = Math.min(384 / width, 576 / height);
      if (scale < 1) {
        const thumbnail = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
        const resized = type === 'image/jpeg' ? thumbnail.toJPEG(85) : thumbnail.toPNG();
        if (resized.length && resized.length < data.length) data = resized;
      }
    }
    url = `data:${type};base64,${data.toString('base64')}`;
  }
  await fs.mkdir(directory, { recursive: true }).then(async () => {
    await fs.writeFile(`${cache}.tmp`, url, 'utf8');
    await fs.rename(`${cache}.tmp`, cache);
  }).catch(() => {});
  return url || null;
}

async function start() {
  try {
    const saved = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'reader-state.json'), 'utf8'));
    if (saved && typeof saved === 'object') {
      const shelf = Array.isArray(saved.shelf) ? saved.shelf : saved.recent;
      savedShelf = Array.isArray(saved.folders);
      // Earlier versions only recorded reading order. Freeze that order for existing folder members.
      const entries = Array.isArray(shelf) ? shelf.map((entry, index) =>
        entry.folderId && !Number.isFinite(entry.folderOrder) ? { ...entry, folderOrder: -1 - index } : entry) : [];
      store = { settings: saved.settings || {}, shelf: entries, folders: savedShelf ? saved.folders : [], books: saved.books || {} };
    }
  } catch {}
  // EPUB files stay local. Documents cannot make network requests or run scripts.
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const protocol = new URL(details.url).protocol;
    const local = ['file:', 'data:', 'blob:', 'devtools:'].includes(protocol);
    callback({ cancel: !local });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1500, height: 960, minWidth: 880, minHeight: 620,
    title: '墨页 · EPUB 阅读器', frame: false, backgroundColor: '#efeee8',
    icon: path.join(root, 'assets', 'icon.ico'), show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false }
  });
  win.once('ready-to-show', () => win.show());
  win.on('maximize', () => win.webContents.send('window:maximized', true));
  win.on('unmaximize', () => win.webContents.send('window:maximized', false));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => { if (url !== appUrl) event.preventDefault(); });
    contents.on('will-attach-webview', event => event.preventDefault());
  });
  win.webContents.on('will-navigate', (event, url) => { if (url !== appUrl) event.preventDefault(); });

  handle('app:init', () => {
    const last = store.shelf[0];
    return { settings: store.settings, recent: recentBooks(), initial: pendingFile || (last ? shelfPath(last) : savedShelf ? null : demoPath) };
  });
  handle('book:open-dialog', async () => {
    const result = await dialog.showOpenDialog(win, { title: '打开 EPUB 电子书', filters: [{ name: 'EPUB 电子书', extensions: ['epub'] }], properties: ['openFile'] });
    return result.canceled ? null : loadBook(result.filePaths[0]);
  });
  handle('book:load', file => loadBook(file));
  handle('book:demo', () => loadBook(demoPath));
  handle('book:shelf', async () => {
    await writeQueue.catch(() => {});
    return { entries: store.shelf, folders: store.folders };
  });
  handle('shelf:folder', async (folderId, input, bookId) => {
    const name = typeof input === 'string' ? input.trim() : '';
    if (!name || name.length > 60) throw new Error('请输入 1 至 60 个字符的文件夹名称');
    const id = folderId ?? crypto.randomUUID();
    await updateStore(current => {
      if (folderId != null && !current.folders.some(f => f.id === id)) throw new Error('找不到这个文件夹');
      if (current.folders.some(f => f.id !== id && f.name.toLowerCase() === name.toLowerCase())) throw new Error('已存在同名文件夹');
      const folders = folderId == null ? [...current.folders, { id, name }] : current.folders.map(f => f.id === id ? { id, name } : f);
      const shelf = bookId == null ? current.shelf : moveToFolder(current.shelf, bookId, id);
      return { ...current, folders, shelf };
    });
    return id;
  });
  handle('shelf:move', (bookId, folderId) => updateStore(current => {
    if (folderId !== null && !current.folders.some(f => f.id === folderId)) throw new Error('找不到这个文件夹');
    return { ...current, shelf: moveToFolder(current.shelf, bookId, folderId) };
  }));
  handle('shelf:remove', bookId => updateStore(current => ({
    ...current, shelf: current.shelf.filter(b => b.id !== bookId)
  })));
  handle('book:shelf-open', id => {
    const entry = store.shelf.find(item => item.id === id);
    if (!entry) throw new Error('找不到这本书的阅读记录');
    return loadBook(shelfPath(entry), id);
  });
  handle('book:shelf-cover', id => {
    // Extract at most one EPUB cover at a time, even when a row comes into view together.
    coverQueue = coverQueue.then(() => shelfCover(id)).catch(() => null);
    return coverQueue;
  });
  handle('book:remember', async (id, metadata) => {
    if (!opened.has(id)) throw new Error('书籍尚未打开');
    const file = opened.get(id);
    const entry = { id, path: file, title: String(metadata.title || path.basename(file)).slice(0, 300), author: String(metadata.author || '').slice(0, 300), openedAt: Date.now(), isDemo: file === demoPath };
    await updateStore(current => {
      const sameBook = item => item.id === id || (entry.isDemo && item.isDemo);
      const previous = current.shelf.find(sameBook);
      return { ...current, shelf: [{ ...previous, ...entry, folderId: previous?.folderId ?? null }, ...current.shelf.filter(item => !sameBook(item))] };
    });
    return recentBooks();
  });
  handle('book:save', async (id, state) => {
    if (!opened.has(id) || !state || typeof state !== 'object') throw new Error('阅读状态无效');
    if (JSON.stringify(state).length > 200000) throw new Error('阅读状态过大');
    await updateStore(current => ({ ...current, books: { ...current.books, [id]: state } }));
  });
  handle('settings:save', settings => updateStore(current => ({ ...current, settings })));
  handle('window:action', action => {
    if (action === 'minimize') win.minimize();
    if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
    if (action === 'fullscreen') win.setFullScreen(!win.isFullScreen());
    if (action === 'close') win.close();
  });
  win.loadURL(appUrl);
}

app.on('window-all-closed', () => app.quit());
let flushed = null;
app.on('before-quit', event => {
  if (flushed === writeQueue) return;
  event.preventDefault();
  const pending = writeQueue;
  pending.catch(() => {}).then(() => { flushed = pending; app.quit(); });
});
