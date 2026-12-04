const $ = id => document.getElementById(id);
const allBooks = '*';
const errorText = error => error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');

export function createBookshelf(openBook, updateRecent) {
  const dialog = $('shelf-dialog'), grid = $('shelf-grid'), status = $('shelf-status');
  const menu = $('shelf-menu'), editor = $('folder-dialog'), form = $('folder-form');
  let library = { entries: [], folders: [] }, selected = allBooks;
  let menuBook, editFolderId, editBookId, observer, revision = 0, refreshId = 0, opening = false;

  function hideMenu() {
    if (menu.matches(':popover-open')) menu.hidePopover();
  }

  function close() {
    hideMenu();
    if (editor.open) editor.close();
    if (dialog.open) dialog.close();
  }

  function selectFolder(id) {
    selected = id;
    render();
    $('shelf-folders').querySelector('[aria-current="true"]').focus();
  }

  async function openEntry(entry) {
    if (opening) return;
    opening = true;
    const view = revision;
    status.textContent = `正在打开《${entry.title}》…`;
    try {
      const data = await window.reader.openShelfBook(entry.id);
      if (!dialog.open || view !== revision) return;
      close();
      await openBook(data);
    } catch (error) {
      if (dialog.open && view === revision) status.textContent = errorText(error);
    } finally {
      opening = false;
    }
  }

  function buttonFor(name, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.onclick = action;
    return button;
  }

  function render() {
    ++revision;
    hideMenu();
    observer?.disconnect();
    const { folders, entries } = library;
    const folder = folders.find(f => f.id === selected);
    if (selected !== null && !folder) selected = allBooks;
    const choices = [{ id: allBooks, name: '全部书籍' }, { id: null, name: '未归类' }, ...folders];
    const nav = $('shelf-folders');
    nav.replaceChildren();
    for (const choice of choices) {
      if (choice === folders[0]) {
        const label = document.createElement('div');
        label.className = 'folder-list-label';
        label.textContent = '我的文件夹';
        nav.append(label);
      }
      const button = buttonFor(choice.name, () => selectFolder(choice.id));
      if (choice.id === selected) button.setAttribute('aria-current', 'true');
      nav.append(button);
    }
    $('folder-heading').textContent = choices.find(choice => choice.id === selected).name;
    $('folder-rename').hidden = !folder;
    const visible = selected === allBooks ? entries : entries.filter(book => (book.folderId ?? null) === selected);
    status.textContent = visible.length ? '' : selected === allBooks ? '书架还是空的。打开 EPUB 后，书籍会自动加入这里。'
      : folder ? '文件夹还是空的。右键点击书籍封面即可将书移到这里。' : '没有未归类的书籍。';
    observer = new IntersectionObserver((items, source) => {
      for (const { target, isIntersecting } of items) {
        if (!isIntersecting) continue;
        source.unobserve(target);
        const image = target.querySelector('img');
        window.reader.shelfCover(target.dataset.bookId).then(async url => {
          if (!url || !target.isConnected || !dialog.open) return;
          image.src = url;
          await image.decode();
          image.hidden = false;
        }).catch(() => {});
      }
    }, { root: grid, rootMargin: '100px' });
    const cards = document.createDocumentFragment();
    for (const entry of visible) {
      const card = $('shelf-book-template').content.firstElementChild.cloneNode(true);
      const button = card.querySelector('button');
      button.title = entry.title;
      card.querySelector('.shelf-book-title').textContent = entry.title;
      card.querySelector('.shelf-cover-title').textContent = entry.title;
      card.querySelector('.shelf-book-author').textContent = entry.author;
      button.onclick = () => openEntry(entry);
      button.oncontextmenu = event => {
        event.preventDefault();
        const rect = button.getBoundingClientRect();
        showMenu(entry, event.clientX || rect.left, event.clientY || rect.top);
      };
      button.onkeydown = event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          const rect = button.getBoundingClientRect();
          showMenu(entry, rect.left, rect.top);
        }
      };
      const cover = card.querySelector('.shelf-cover');
      cover.dataset.bookId = entry.id;
      observer.observe(cover);
      cards.append(card);
    }
    grid.replaceChildren(cards);
    grid.scrollTop = 0;
  }

  async function reload() {
    const request = ++refreshId;
    const result = await window.reader.shelf();
    if (request !== refreshId) return;
    library = result;
    updateRecent(result.entries.slice(0, 12));
    if (dialog.open) render();
  }

  async function show() {
    if (!dialog.open) dialog.showModal();
    status.textContent = '正在读取书架…';
    try { await reload(); }
    catch (error) { status.textContent = errorText(error); }
  }

  async function editBook(action) {
    hideMenu();
    try {
      await action();
      await reload();
    } catch (error) { status.textContent = errorText(error); }
  }

  function showMenu(entry, x, y) {
    menuBook = entry;
    const destinations = [{ id: null, name: '未归类' }, ...library.folders];
    const list = $('move-folders');
    list.replaceChildren();
    for (const folder of destinations) {
      const button = buttonFor(folder.name, () => editBook(() => window.reader.moveShelfBook(entry.id, folder.id)));
      button.disabled = folder.id === (entry.folderId ?? null);
      list.append(button);
    }
    menu.showPopover();
    menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight - 4)) + 'px';
    menu.querySelector('button:not(:disabled)').focus({ preventScroll: true });
  }

  function editFolder(folder, bookId = null) {
    hideMenu();
    editFolderId = folder?.id ?? null;
    editBookId = bookId;
    $('folder-prompt').textContent = folder ? '重命名文件夹' : '新建文件夹';
    $('folder-name').value = folder?.name ?? '';
    $('folder-error').textContent = '';
    editor.showModal();
    $('folder-name').focus();
    $('folder-name').select();
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const id = await window.reader.saveFolder(editFolderId, $('folder-name').value, editBookId);
      if (editor.open) { selected = id; editor.close(); }
      await reload();
    } catch (error) {
      (editor.open ? $('folder-error') : status).textContent = errorText(error);
    } finally { submit.disabled = false; }
  };
  $('shelf-remove').onclick = () => editBook(() => window.reader.removeShelfBook(menuBook.id));
  $('move-new').onclick = () => editFolder(null, menuBook.id);
  $('folder-create').onclick = () => editFolder(null);
  $('folder-rename').onclick = () => editFolder(library.folders.find(f => f.id === selected));
  $('folder-cancel').onclick = () => editor.close();
  $('shelf-close').onclick = close;
  dialog.addEventListener('close', event => {
    if (event.target === dialog && !dialog.open) observer?.disconnect();
  });
  return { show, close };
}
