const $ = id => document.getElementById(id);
const allBooks = '*';
const bookDragType = 'application/x-moye-shelf-book';
const errorText = error => error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');

function describeFolders(folders, booksByFolder) {
  const children = Map.groupBy(folders, folder => folder.parentId ?? null);
  const rows = [];
  function visit(folder, parent) {
    const books = booksByFolder.get(folder.id) ?? [];
    const row = { folder, path: parent ? parent.path + ' / ' + folder.name : folder.name,
      depth: parent ? parent.depth + 1 : 0, count: books.length,
      cover: books.reduce((last, book) => !last || book.folderOrder > last.folderOrder ? book : last, null) };
    rows.push(row);
    for (const child of children.get(folder.id) ?? []) {
      const nested = visit(child, row);
      row.count += nested.count;
      if (nested.cover && (!row.cover || nested.cover.folderOrder > row.cover.folderOrder)) row.cover = nested.cover;
    }
    return row;
  }
  for (const root of children.get(null) ?? []) visit(root, null);
  return rows;
}

function bindContextMenu(button, show) {
  function open(event) {
    event.preventDefault();
    const rect = button.getBoundingClientRect();
    show(event.clientX || rect.left, event.clientY || rect.top);
  }
  button.oncontextmenu = open;
  button.onkeydown = event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event);
  };
}

export function createBookshelf(openBook, updateRecent) {
  const dialog = $('shelf-dialog'), grid = $('shelf-grid'), status = $('shelf-status');
  const menu = $('shelf-menu'), editor = $('folder-dialog'), form = $('folder-form');
  let library = { entries: [], folders: [] }, selected = allBooks;
  let menuBook, menuFolder, editFolderId, editBookId, observer, revision = 0, refreshId = 0, opening = false;
  let folderRows = [];
  let draggedBook = null;

  function endDrag() {
    draggedBook = null;
    dialog.querySelectorAll('.drop-target').forEach(target => target.classList.remove('drop-target'));
  }

  function enableDrop(target, folderId) {
    const accepts = event => draggedBook && (draggedBook.folderId ?? null) !== folderId && event.dataTransfer.types.includes(bookDragType);
    target.ondragover = event => {
      if (!accepts(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      target.classList.add('drop-target');
    };
    target.ondragleave = event => {
      if (!target.contains(event.relatedTarget)) target.classList.remove('drop-target');
    };
    target.ondrop = event => {
      if (!accepts(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const id = event.dataTransfer.getData(bookDragType);
      const valid = id === draggedBook.id;
      endDrag();
      if (valid) editBook(() => window.reader.moveShelfBook(id, folderId));
    };
  }

  function hideMenu() {
    if (menu.matches(':popover-open')) menu.hidePopover();
  }

  function close() {
    hideMenu();
    endDrag();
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

  function coverCard(title, detail, representative) {
    const card = $('shelf-book-template').content.firstElementChild.cloneNode(true);
    card.querySelector('button').title = title;
    card.querySelector('.shelf-book-title').textContent = title;
    card.querySelector('.shelf-book-author').textContent = detail;
    const cover = card.querySelector('.shelf-cover');
    if (representative) {
      cover.querySelector('.shelf-cover-title').textContent = representative.title;
      cover.dataset.bookId = representative.id;
      observer.observe(cover);
    } else {
      cover.querySelector('use').setAttribute('href', '#i-folder');
      cover.querySelector('.shelf-cover-title').hidden = true;
    }
    return card;
  }

  function render() {
    ++revision;
    hideMenu();
    observer?.disconnect();
    const { folders, entries } = library;
    const folder = folders.find(f => f.id === selected);
    if (selected !== null && !folder) selected = allBooks;
    const groups = Map.groupBy(entries, entry => entry.folderId ?? null);
    folderRows = describeFolders(folders, groups);
    const choices = [{ id: allBooks, name: '全部书籍' }, { id: null, name: '未归类' },
      ...folderRows.map(row => ({ ...row.folder, path: row.path, depth: row.depth }))];
    const nav = $('shelf-folders');
    nav.replaceChildren();
    for (const choice of choices) {
      if (choice.id === folderRows[0]?.folder.id) {
        const label = document.createElement('div');
        label.className = 'folder-list-label';
        label.textContent = '我的文件夹';
        nav.append(label);
      }
      const button = buttonFor(choice.name, () => selectFolder(choice.id));
      if (choice.path) {
        button.title = choice.path;
        button.setAttribute('aria-label', choice.path);
        button.style.paddingInlineStart = (12 + Math.min(choice.depth, 6) * 12) + 'px';
      }
      if (choice.id === selected) button.setAttribute('aria-current', 'true');
      enableDrop(button, choice.id === allBooks ? null : choice.id);
      nav.append(button);
    }
    $('folder-heading').textContent = choices.find(choice => choice.id === selected).name;
    $('folder-rename').hidden = !folder;
    $('folder-up').hidden = !folder;
    $('folder-up').onclick = () => selectFolder(folder?.parentId ?? allBooks);
    const atRoot = selected === allBooks;
    const visible = groups.get(atRoot ? null : selected) ?? [];
    const visibleFolders = selected === null ? [] : folderRows.filter(row => (row.folder.parentId ?? null) === (folder?.id ?? null));
    status.textContent = visible.length || visibleFolders.length ? '' : atRoot ? '书架还是空的。打开 EPUB 后，书籍会自动加入这里。'
      : folder ? '文件夹还是空的。可将书籍拖到这个文件夹。' : '没有未归类的书籍。';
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
    for (const { folder, count, cover } of visibleFolders) {
      const card = coverCard(folder.name, `${count} 本书`, cover);
      const button = card.querySelector('button');
      button.className = 'shelf-folder';
      button.setAttribute('aria-label', `打开文件夹「${folder.name}」，${count} 本书`);
      button.onclick = () => selectFolder(folder.id);
      bindContextMenu(button, (x, y) => showFolderMenu(folder, x, y));
      enableDrop(button, folder.id);
      cards.append(card);
    }
    for (const entry of visible) {
      const card = coverCard(entry.title, entry.author, entry);
      const button = card.querySelector('button');
      button.onclick = () => openEntry(entry);
      button.draggable = true;
      button.ondragstart = event => {
        draggedBook = entry;
        event.dataTransfer.setData(bookDragType, entry.id);
        event.dataTransfer.effectAllowed = 'move';
      };
      button.ondragend = endDrag;
      bindContextMenu(button, (x, y) => showMenu(entry, x, y));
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
    $('book-menu-actions').hidden = false;
    $('shelf-remove-folder').hidden = true;
    const destinations = [{ id: null, name: '未归类' }, ...folderRows.map(row => ({ id: row.folder.id, name: row.path }))];
    const list = $('move-folders');
    list.replaceChildren();
    for (const folder of destinations) {
      const button = buttonFor(folder.name, () => editBook(() => window.reader.moveShelfBook(entry.id, folder.id)));
      button.disabled = folder.id === (entry.folderId ?? null);
      list.append(button);
    }
    positionMenu(x, y, $('book-menu-actions').querySelector('button:not(:disabled)'));
  }

  function showFolderMenu(folder, x, y) {
    menuFolder = folder;
    $('book-menu-actions').hidden = true;
    $('shelf-remove-folder').hidden = false;
    positionMenu(x, y, $('shelf-remove-folder'));
  }

  function positionMenu(x, y, focus) {
    menu.showPopover();
    menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight - 4)) + 'px';
    focus.focus({ preventScroll: true });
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
      const parentId = selected === allBooks ? null : selected;
      const id = await window.reader.saveFolder(editFolderId, $('folder-name').value, editBookId, parentId);
      if (editor.open) { selected = id; editor.close(); }
      await reload();
    } catch (error) {
      (editor.open ? $('folder-error') : status).textContent = errorText(error);
    } finally { submit.disabled = false; }
  };
  $('shelf-remove').onclick = () => editBook(() => window.reader.removeShelfBook(menuBook.id));
  $('shelf-remove-folder').onclick = () => editBook(() => window.reader.removeFolder(menuFolder.id));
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
