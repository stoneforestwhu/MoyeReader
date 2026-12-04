import test from 'node:test';
import assert from 'node:assert/strict';
import operations from '../src/shelf-folders.cjs';

const { saveFolder, removeFolder } = operations;

test('deleting a nested folder promotes only direct contents and preserves reading and cover order', () => {
  const state = {
    folders: [{ id: 'p', name: '文学' }, { id: 'f', name: '散文', parentId: 'p' },
      { id: 'g', name: '游记', parentId: 'f' }, { id: 'h', name: '欧洲', parentId: 'g' }],
    shelf: [{ id: 'last', folderId: 'f', folderOrder: 2 }, { id: 'deep', folderId: 'h', folderOrder: 3 },
      { id: 'parent', folderId: 'p', folderOrder: 10 }, { id: 'first', folderId: 'f', folderOrder: 1 }],
    books: { last: { position: 'cfi', bookmarks: ['mark'] } }
  };
  const next = removeFolder(state, 'f');
  assert.deepEqual(next.folders.map(f => [f.id, f.parentId]), [['p', undefined], ['g', 'p'], ['h', 'g']]);
  assert.deepEqual(next.shelf.map(b => [b.id, b.folderId, b.folderOrder]),
    [['last', 'p', 12], ['deep', 'h', 3], ['parent', 'p', 10], ['first', 'p', 11]]);
  assert.equal(next.books, state.books);
  assert.equal(removeFolder(next, 'f'), next);
  const root = removeFolder(next, 'p');
  assert.deepEqual(root.shelf.map(b => b.folderId), [null, 'h', null, null]);
  assert.deepEqual(root.folders.map(f => [f.id, f.parentId]), [['g', null], ['h', 'g']]);
});

test('promotion keeps same-name folders distinct and reserves other children’s names', () => {
  const folders = [{ id: 'old', name: '资料' }, { id: 'keep', name: '历史' },
    { id: 'lift', name: '历史', parentId: 'old' }, { id: 'reserved', name: '历史（2）', parentId: 'old' }];
  const next = removeFolder({ folders, shelf: [{ id: 'b', folderId: 'lift' }] }, 'old');
  assert.deepEqual(next.folders.map(f => f.name), ['历史', '历史（3）', '历史（2）']);
  assert.equal(next.shelf[0].folderId, 'lift');
});

test('folder names are unique among siblings and renaming preserves the parent', () => {
  const state = { folders: [{ id: 'p', name: '文学' }, { id: 'r', name: '历史' }], shelf: [] };
  const { folder, state: nested } = saveFolder(state, null, '历史', null, 'p');
  assert.throws(() => saveFolder(nested, null, '历史', null, 'p'), /同名/);
  assert.throws(() => saveFolder(nested, null, '新建', null, 'gone'), /已删除/);
  assert.equal(saveFolder(nested, folder.id, '随笔', null).folder.parentId, 'p');
});
