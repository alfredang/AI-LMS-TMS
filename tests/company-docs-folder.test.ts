import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staffEmailAttachmentGroups } from '../lib/orderIntake/orderIntakeRule';
import { companyDocsFolder, listFolderDocuments } from '../lib/orderIntake/companyDocsFolder';

/**
 * The company's supporting documents folder (user rule, 2027-01-02): "<Course Run ID>_<Company Name>", anyone
 * with the link can edit. The form is public, so a folder is never handed out by its name alone.
 */
function fakeDrive(folders: Array<{ id: string; name: string; parent: string; trashed?: boolean }>, options: { refuseSharing?: boolean } = {}) {
  const shared: Array<{ fileId: string; role: string; type: string }> = [];
  const drive: any = {
    files: {
      list: async ({ q }: { q: string }) => {
        const parent = /'([^']+)' in parents/.exec(q)?.[1];
        const name = /name = '((?:[^'\\]|\\.)*)'/.exec(q)?.[1]?.replace(/\\(.)/g, '$1');
        return { data: { files: folders.filter((f) => f.parent === parent && !f.trashed && (!name || f.name === name)).map((f) => ({ id: f.id, name: f.name })) } };
      },
      create: async ({ requestBody }: any) => {
        const id = `new${folders.length}`;
        folders.push({ id, name: requestBody.name, parent: requestBody.parents[0] });
        return { data: { id } };
      },
      get: async ({ fileId }: any) => {
        const f = folders.find((x) => x.id === fileId);
        if (!f) throw new Error('File not found');
        return { data: f };
      },
    },
    permissions: {
      create: async ({ fileId, requestBody }: any) => {
        if (options.refuseSharing) throw new Error('sharing is not allowed');
        shared.push({ fileId, role: requestBody.role, type: requestBody.type });
        return { data: {} };
      },
    },
  };
  return { drive, shared, folders };
}
const input = { companyName: 'Acme Pte Ltd', courseRunId: '1361797', courseCode: 'TGS-1', ibf: false };

test('a new folder is named by run and company, and only it is shared: anyone with the link can edit', async () => {
  const { drive, shared, folders } = fakeDrive([{ id: 'rootA', name: 'WSQ Supporting Document', parent: 'parentA' }]);
  const f = await companyDocsFolder(drive, { ...input, parentId: 'parentA' });
  assert.equal(f.name, '1361797_Acme Pte Ltd');
  assert.equal(folders.find((x) => x.id === f.id)?.parent, 'rootA');
  assert.equal(f.created, true);
  assert.deepEqual(shared, [{ fileId: f.id, role: 'writer', type: 'anyone' }]);
});

test('typing another company\'s name never opens that company\'s folder', async () => {
  const { drive, shared } = fakeDrive([
    { id: 'rootB', name: 'WSQ Supporting Document', parent: 'parentB' }, { id: 'theirs', name: '1361797_Acme Pte Ltd', parent: 'rootB' }]);
  const f = await companyDocsFolder(drive, { ...input, parentId: 'parentB' });
  assert.notEqual(f.id, 'theirs');
  assert.equal(f.name, '1361797_Acme Pte Ltd (2)');
  assert.ok(!shared.some((s) => s.fileId === 'theirs'));
});

test('the same order, UEN and contact reuse their folder, which the page must not show (created: false)', async () => {
  const { drive } = fakeDrive([{ id: 'rootC', name: 'WSQ Supporting Document', parent: 'parentC' }, { id: 'mine', name: '1361797_Acme Pte Ltd', parent: 'rootC' }]);
  const f = await companyDocsFolder(drive, { ...input, parentId: 'parentC', reuseId: 'mine' });
  assert.equal(f.id, 'mine');
  assert.equal(f.created, false);
});

test('a binned folder is replaced by a new one; refused sharing is reported, not hidden', async () => {
  const { drive } = fakeDrive([
    { id: 'rootD', name: 'WSQ Supporting Document', parent: 'parentD' }, { id: 'old', name: '1361797_Acme Pte Ltd', parent: 'rootD', trashed: true }], { refuseSharing: true });
  const f = await companyDocsFolder(drive, { ...input, parentId: 'parentD', reuseId: 'old' });
  assert.equal(f.created, true);
  assert.equal(f.shared, false);
});

test('files the company added are listed; Google Docs and other file types are left to the folder', async () => {
  const drive: any = { files: { list: async () => ({ data: { files: [
    { id: '1', name: 'cpf.pdf', mimeType: 'application/pdf', size: '12' }, { id: '2', name: 'notes', mimeType: 'application/vnd.google-apps.document' },
    { id: '3', name: 'setup.exe', mimeType: 'application/x-msdownload', size: '9' }] } }) } };
  assert.deepEqual((await listFolderDocuments(drive, 'f')).map((f) => f.name), ['cpf.pdf']);
});

test('every document is attached to the staff email: a large set is spread over several emails, none left out', () => {
  const file = (name: string, size: number) => ({ name, content: { length: size } });
  const names = (groups: Array<Array<{ name: string }>>) => groups.map((g) => g.map((f) => f.name));
  assert.deepEqual(names(staffEmailAttachmentGroups([file('a', 5), file('b', 5)], 1, 18)), [['a', 'b']]);
  assert.deepEqual(names(staffEmailAttachmentGroups([file('a', 15), file('b', 15), file('c', 3), file('d', 1)], 1, 18)), [['a'], ['b', 'c'], ['d']]);
  // The Excel file leaves no room for the first document: the form's own email goes without one.
  assert.deepEqual(names(staffEmailAttachmentGroups([file('a', 15)], 4, 18)), [[], ['a']]);
  assert.deepEqual(names(staffEmailAttachmentGroups([file('huge', 30), file('b', 1)], 0, 18)), [[], ['huge'], ['b']]);
  assert.deepEqual(names(staffEmailAttachmentGroups([], 2, 18)), [[]]);
});
