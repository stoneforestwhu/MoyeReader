const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');
const { app } = require('electron');

const root = path.join(__dirname, '..');
const output = path.join(root, 'test-output');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run() {
  const resume = process.argv.find(arg => arg.startsWith('--resume-profile='));
  const profile = resume ? resume.slice('--resume-profile='.length) : await fs.mkdtemp(path.join(output, 'folder-test-'));
  const statePath = path.join(profile, 'reader-state.json');
  const readState = async () => JSON.parse(await fs.readFile(statePath, 'utf8'));
  const source = path.join(profile, 'original.epub');
  if (!resume) {
    await fs.copyFile(path.join(root, 'assets', '山海之间.epub'), source);
    const illustrated = path.join(profile, 'illustrated.epub');
    const zip = await JSZip.loadAsync(await fs.readFile(source));
    const opf = await zip.file('OEBPS/content.opf').async('string');
    zip.file('OEBPS/content.opf', opf.replace('</manifest>', '<item id="cover" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/></manifest>'));
    zip.file('OEBPS/cover.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="180"><rect width="120" height="180" fill="#386854"/></svg>');
    await fs.writeFile(illustrated, await zip.generateAsync({ type: 'nodebuffer' }));
    const entries = [];
    for (const file of [source, illustrated]) {
      const id = createHash('sha256').update(await fs.readFile(file)).digest('hex');
      entries.push({ id, path: file, title: path.basename(file), author: '墨页' });
    }
    await fs.writeFile(statePath, JSON.stringify({ shelf: entries, books: {}, settings: {} }));
  }
  app.setPath('userData', profile);
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  const created = new Promise(resolve => app.once('browser-window-created', (_event, window) => resolve(window)));
  require(process.env.MOYE_TEST_MAIN || '../src/main.cjs');
  const win = await created;
  const execute = script => win.webContents.executeJavaScript(script);
  const element = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => execute(`${element(selector)}.click()`);
  const wait = async condition => {
    for (let i = 0; i < 150; i++) {
      if (await execute(condition).catch(() => false)) return;
      await pause(60);
    }
    throw new Error('Timed out waiting for ' + condition);
  };
  const gridCount = count => wait(`document.querySelectorAll('.shelf-book').length === ${count}`);
  const heading = name => wait(`${element('#folder-heading')}.textContent === ${JSON.stringify(name)}`);
  const choose = (container, name) => execute(`Array.from(${element(container)}.querySelectorAll('button')).find(b => b.textContent === ${JSON.stringify(name)}).click()`);
  const nameFolder = async name => {
    await wait(`${element('#folder-dialog')}.open`);
    await execute(`${element('#folder-name')}.value = ${JSON.stringify(name)}`);
    await click('#folder-form button[type=submit]');
    await heading(name);
  };
  const context = async (selector = '.shelf-book .shelf-cover') => {
    const { x, y } = await execute(`(() => { const rect = ${element(selector)}.getBoundingClientRect(); return { x: Math.round(rect.left + 12), y: Math.round(rect.top + 12) }; })()`);
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, button: 'right', x, y, clickCount: 1 });
    await wait(`${element('#shelf-menu')}.matches(':popover-open')`);
  };
  const openShelf = async () => { await click('#shelf-btn'); await wait(`${element('#shelf-dialog')}.open`); };
  const folderCover = id => wait(`${element('.shelf-folder .shelf-cover')}.dataset.bookId === ${JSON.stringify(id)}`);
  async function dragBook(sourceSelector, destination) {
    const center = selector => execute(`(() => { const node = ${element(selector)}; node.scrollIntoView({block:'nearest'}); const r = node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    const start = await center(sourceSelector), end = await center(destination);
    const cdp = win.webContents.debugger;
    cdp.attach();
    let dragData;
    const capture = (_event, method, params) => { if (method === 'Input.dragIntercepted') dragData = params.data; };
    cdp.on('message', capture);
    try {
      await cdp.sendCommand('Input.setInterceptDrags', { enabled: true });
      await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start });
      await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
      await pause(80);
      await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + 14, y: start.y, button: 'left', buttons: 1 });
      await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...end, button: 'left', buttons: 1 });
      for (let i = 0; i < 50 && !dragData; i++) await pause(40);
      assert.ok(dragData, 'dragging the cover should start a native book drag');
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await cdp.sendCommand('Input.dispatchDragEvent', { type, ...end, data: dragData });
      }
      await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left' });
    } finally { cdp.off('message', capture); cdp.detach(); }
  }

  if (resume) {
    const saved = await readState();
    if (saved.shelf.length) {
      await wait(`${element('#section-progress')}.textContent.includes('第 1 /')`);
      await openShelf();
      await gridCount(saved.shelf.filter(book => !book.folderId).length);
    } else {
      await wait(`${element('#shelf-dialog')}.open`);
      await gridCount(0);
    }
    async function verifyLevel(parentId) {
      const children = saved.folders.filter(f => (f.parentId ?? null) === parentId);
      const books = saved.shelf.filter(b => (b.folderId ?? null) === parentId);
      await gridCount(books.length);
      await wait(`document.querySelectorAll('.shelf-folder').length === ${children.length}`);
      assert.deepEqual(await execute("Array.from(document.querySelectorAll('.shelf-book .shelf-cover'), cover => cover.dataset.bookId).sort()"), books.map(b => b.id).sort());
      for (const child of children) {
        await execute(`Array.from(document.querySelectorAll('.shelf-folder')).find(b => b.title === ${JSON.stringify(child.name)}).click()`);
        await heading(child.name);
        await verifyLevel(child.id);
        await click('#folder-up');
      }
    }
    await verifyLevel(null);
    console.log('Restart preserved the shelf and folder membership.');
  } else {
    await wait(`${element('#section-progress')}.textContent.includes('第 1 /')`);
    await click('#bookmark-btn');
    await openShelf();
    await gridCount(2);
    for (const name of ['文学', '散文', '游记']) {
      await click('#folder-create');
      await nameFolder(name);
    }
    await choose('#shelf-folders', '全部书籍');
    await gridCount(2);
    await context();
    await choose('#move-folders', '文学 / 散文');
    await gridCount(1);
    await context();
    await choose('#move-folders', '文学 / 散文 / 游记');
    await gridCount(0);
    await click('.shelf-folder[title="文学"]');
    await heading('文学');
    await context('.shelf-folder[title="散文"] .shelf-cover');
    await click('#shelf-remove-folder');
    await gridCount(1);
    await click('.shelf-folder[title="游记"]');
    await heading('游记');
    await gridCount(1);
    await click('#folder-up');
    await heading('文学');
    const promoted = await readState();
    const literature = promoted.folders.find(f => f.name === '文学');
    const travel = promoted.folders.find(f => f.name === '游记');
    assert.equal(travel.parentId, literature.id);
    assert.deepEqual(promoted.shelf.map(b => b.folderId), [literature.id, travel.id]);
    const nestedProfile = path.join(profile, 'nested-copy');
    await fs.mkdir(nestedProfile);
    await fs.copyFile(statePath, path.join(nestedProfile, 'reader-state.json'));
    await click('#folder-up');
    await heading('全部书籍');
    for (const [name, count] of [['文学', 1], ['游记', 2]]) {
      await context(`.shelf-folder[title="${name}"] .shelf-cover`);
      await click('#shelf-remove-folder');
      await gridCount(count);
    }
    assert.equal((await readState()).folders.length, 0);
    await click('#folder-create');
    await nameFolder('随笔');
    await gridCount(0);
    await choose('#shelf-folders', '全部书籍');
    await gridCount(2);
    const [first, second] = (await readState()).shelf;
    await dragBook('.shelf-book .shelf-cover', '.shelf-folder');
    await gridCount(1);
    await folderCover(first.id);
    await context();
    await choose('#move-folders', '随笔');
    await gridCount(0);
    await folderCover(second.id);
    await wait(`!${element('.shelf-folder img')}.hidden && ${element('.shelf-folder img')}.naturalWidth === 120`);
    await click('.shelf-folder');
    await gridCount(2);
    await click('#folder-rename');
    await nameFolder('文学随笔');
    const folder = (await readState()).folders[0];
    assert.equal(folder.name, '文学随笔');
    const groupedProfile = path.join(profile, 'grouped-copy');
    await fs.mkdir(groupedProfile);
    await fs.copyFile(statePath, path.join(groupedProfile, 'reader-state.json'));
    await click('.shelf-book');
    await wait(`!${element('#shelf-dialog')}.open`);
    const openedAt = (await readState()).shelf[0].openedAt;
    win.webContents.send('book:external', source);
    await wait(`window.reader.shelf().then(s => s.entries[0].openedAt > ${openedAt} && s.entries[0].folderId === ${JSON.stringify(folder.id)})`);
    await openShelf();
    await choose('#shelf-folders', '全部书籍');
    await folderCover(second.id);
    await click('.shelf-folder');
    await gridCount(2);
    await dragBook('.shelf-book .shelf-cover[data-book-id="' + second.id + '"]', '#shelf-folders button:nth-child(2)');
    await gridCount(1);
    await choose('#shelf-folders', '全部书籍');
    await folderCover(first.id);
    await click('.shelf-folder');
    await gridCount(1);
    await context();
    await click('#shelf-remove');
    await gridCount(0);
    const afterRemove = await readState();
    assert.equal(afterRemove.shelf.length, 1);
    const id = createHash('sha256').update(await fs.readFile(source)).digest('hex');
    assert.equal(afterRemove.books[id].bookmarks.length, 1);
    assert.ok(afterRemove.books[id].position);
    assert.equal(await execute('window.reader.init().then(s => s.recent.length)'), 1);
    win.webContents.send('book:external', source);
    await wait(`window.reader.shelf().then(s => s.entries.length === 2)`);
    assert.equal((await readState()).books[id].bookmarks.length, 1);
    await openShelf();
    await choose('#shelf-folders', '未归类');
    await gridCount(2);
    await context();
    await click('#move-new');
    await nameFolder('短篇');
    await gridCount(1);
    await context();
    await choose('#move-folders', '未归类');
    await gridCount(0);
    await choose('#shelf-folders', '全部书籍');
    await gridCount(2);
    for (const remaining of [1, 0]) {
      await context();
      await click('#shelf-remove');
      await gridCount(remaining);
    }
    assert.equal((await readState()).shelf.length, 0);
    console.log('Folder covers, native drag-and-drop, folder management and reading state passed. Profile: ' + profile);
  }
  app.quit();
}

run().catch(error => { console.error(error); app.exit(1); });
