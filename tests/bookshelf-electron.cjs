const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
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
    const entries = [];
    for (const file of [source, path.join(output, 'epub2-fixture.epub')]) {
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
  const context = async () => {
    const { x, y } = await execute(`(() => { const rect = ${element('.shelf-cover')}.getBoundingClientRect(); return { x: Math.round(rect.left + 12), y: Math.round(rect.top + 12) }; })()`);
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, button: 'right', x, y, clickCount: 1 });
    await wait(`${element('#shelf-menu')}.matches(':popover-open')`);
  };
  const openShelf = async () => { await click('#shelf-btn'); await wait(`${element('#shelf-dialog')}.open`); };

  if (resume) {
    const saved = await readState();
    if (saved.shelf.length) {
      await wait(`${element('#section-progress')}.textContent.includes('第 1 /')`);
      await openShelf();
      await gridCount(saved.shelf.length);
    } else {
      await wait(`${element('#shelf-dialog')}.open && ${element('#shelf-status')}.textContent.includes('空')`);
      await gridCount(0);
    }
    await choose('#shelf-folders', '文学随笔');
    await heading('文学随笔');
    await gridCount(saved.shelf.length ? 1 : 0);
    console.log('Restart preserved the shelf and folder membership.');
  } else {
    await wait(`${element('#section-progress')}.textContent.includes('第 1 /')`);
    await click('#bookmark-btn');
    await openShelf();
    await gridCount(2);
    await click('#folder-create');
    await nameFolder('随笔');
    await gridCount(0);
    await choose('#shelf-folders', '未归类');
    await gridCount(2);
    await context();
    await choose('#move-folders', '随笔');
    await gridCount(1);
    await choose('#shelf-folders', '随笔');
    await gridCount(1);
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
    console.log('Folder creation, rename, move, right-click removal and re-opening passed. Profile: ' + profile);
  }
  app.quit();
}

run().catch(error => { console.error(error); app.exit(1); });
