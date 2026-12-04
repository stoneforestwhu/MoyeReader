const { randomUUID } = require('node:crypto');

function latestOrder(entries) {
  return entries.reduce((max, entry) => Math.max(max, entry.folderOrder ?? 0), 0);
}

function moveToFolder(entries, bookId, folderId) {
  const book = entries.find(entry => entry.id === bookId);
  if (!book) throw new Error('书籍已从书架删除');
  if ((book.folderId ?? null) === folderId) return entries;
  const folderOrder = folderId === null ? null : latestOrder(entries) + 1;
  return entries.map(entry => entry.id === bookId ? { ...entry, folderId, folderOrder } : entry);
}

function saveFolder(current, id, name, bookId, parentId = null) {
  name = typeof name === 'string' ? name.trim() : '';
  if (!name || name.length > 60) throw new Error('请输入 1 至 60 个字符的文件夹名称');
  const previous = current.folders.find(f => f.id === id);
  if (id != null && !previous) throw new Error('找不到这个文件夹');
  if (previous) parentId = previous.parentId ?? null;
  if (parentId !== null && !current.folders.some(f => f.id === parentId)) throw new Error('上一级文件夹已删除');
  if (current.folders.some(f => f.id !== id && (f.parentId ?? null) === parentId && f.name.toLowerCase() === name.toLowerCase())) {
    throw new Error('当前目录下已存在同名文件夹');
  }
  const folder = { id: id ?? randomUUID(), name, parentId };
  const folders = previous ? current.folders.map(f => f.id === id ? folder : f) : [...current.folders, folder];
  const shelf = bookId == null ? current.shelf : moveToFolder(current.shelf, bookId, folder.id);
  return { folder, state: { ...current, folders, shelf } };
}

function removeFolder(current, id) {
  const removed = current.folders.find(folder => folder.id === id);
  if (!removed) return current;
  const parentId = removed.parentId ?? null;
  const remaining = current.folders.filter(folder => folder.id !== id);
  const names = new Set(remaining.filter(folder => (folder.parentId ?? null) === parentId).map(folder => folder.name.toLowerCase()));
  // Reserve nonconflicting child names before assigning suffixes to other children.
  const collisions = new Set();
  for (const folder of remaining.filter(folder => folder.parentId === id)) {
    const key = folder.name.toLowerCase();
    if (names.has(key)) collisions.add(folder.id);
    names.add(key);
  }
  const folders = remaining.map(folder => {
    if (folder.parentId !== id) return folder;
    let name = folder.name;
    if (collisions.has(folder.id)) {
      let number = 2;
      do {
        const suffix = `（${number++}）`;
        name = folder.name.slice(0, 60 - suffix.length) + suffix;
      } while (names.has(name.toLowerCase()));
      names.add(name.toLowerCase());
    }
    return { ...folder, parentId, name };
  });
  const members = current.shelf.filter(book => book.folderId === id).sort((a, b) => a.folderOrder - b.folderOrder);
  let order = latestOrder(current.shelf);
  const promoted = new Map(members.map(book => [book.id, { ...book, folderId: parentId, folderOrder: parentId === null ? null : ++order }]));
  return { ...current, folders, shelf: current.shelf.map(book => promoted.get(book.id) ?? book) };
}

module.exports = { moveToFolder, saveFolder, removeFolder };
