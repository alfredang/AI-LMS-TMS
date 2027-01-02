import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staffEmailAttachmentGroups } from '../lib/orderIntake/orderIntakeRule';
import pool from '../lib/db';
import { companyDocsFolder, listFolderDocuments, openForLinkEditing } from '../lib/orderIntake/companyDocsFolder';
import { checkCompanyDocsFolders } from '../lib/orderIntake/companyDocsFolderCheck';

/**
 * The company's supporting documents folder (user rule, 2027-01-02): "<Course Run ID>_<Company Name>", anyone
 * with the link can edit. The form is public, so a folder is never handed out by its name alone.
 */
function fakeDrive(folders: Array<{ id: string; name: string; parent: string; trashed?: boolean }>, options: { refuseSharing?: boolean; refuseTimes?: number; ignoreSharing?: boolean; links?: Record<string, string> } = {}) {
  const shared: Array<{ fileId: string; role: string; type: string }> = [];
  const links: Record<string, string> = { ...options.links };
  let refusals = options.refuseTimes ?? 0;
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
        if (!f) throw Object.assign(new Error('File not found'), { code: 404 });
        return { data: f };
      },
    },
    permissions: {
      create: async ({ fileId, requestBody }: any) => {
        if (options.refuseSharing || refusals-- > 0) throw new Error('sharing is not allowed');
        shared.push({ fileId, role: requestBody.role, type: requestBody.type });
        if (!options.ignoreSharing) links[fileId] = requestBody.role;
        return { data: {} };
      },
      update: async ({ fileId, requestBody }: any) => { links[fileId] = requestBody.role; return { data: {} }; },
      list: async ({ fileId }: any) => ({ data: { permissions: [
        { id: 'owner', type: 'user', role: 'owner' }, ...(links[fileId] ? [{ id: 'anyoneWithLink', type: 'anyone', role: links[fileId] }] : [])] } }),
    },
  };
  return { drive, shared, folders, links };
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

test('files the company added are listed; Google Docs and other file types are named to staff, not read', async () => {
  const drive: any = { files: { list: async () => ({ data: { files: [
    { id: '1', name: 'cpf.pdf', mimeType: 'application/pdf', size: '12' }, { id: '2', name: 'notes', mimeType: 'application/vnd.google-apps.document' },
    { id: '3', name: 'payslips.zip', mimeType: 'application/zip', size: '9' }, { id: '4', name: 'photo.JPG', mimeType: 'image/jpeg', size: '9' }] } }) } };
  const found = await listFolderDocuments(drive, 'f');
  assert.deepEqual(found.files.map((f) => f.name), ['cpf.pdf', 'photo.JPG']);
  assert.deepEqual(found.others, ['notes', 'payslips.zip']);
});

test('a folder dragged into the company folder is read too, once', async () => {
  const FOLDER = 'application/vnd.google-apps.folder';
  const tree: Record<string, any[]> = {
    top: [{ id: 'a', name: 'a.pdf', mimeType: 'application/pdf' }, { id: 'sub', name: 'CPF', mimeType: FOLDER }],
    sub: [{ id: 'b', name: 'b.docx', mimeType: 'application/x' }, { id: 'top', name: 'loop', mimeType: FOLDER }],
  };
  const drive: any = { files: { list: async ({ q }: any) => ({ data: { files: tree[/'([^']+)' in parents/.exec(q)![1]] } }) } };
  const found = await listFolderDocuments(drive, 'top');
  assert.deepEqual(found.files.map((f) => f.name), ['a.pdf', 'b.docx']);
  assert.deepEqual(found.others, []);
});

test('sharing is tried again, a view-only link becomes edit, and only what Google reads back counts', async () => {
  const again = fakeDrive([], { refuseTimes: 2 });
  assert.deepEqual(await openForLinkEditing(again.drive, 'x', [0, 0]), { open: true, restored: true, error: null });
  const viewOnly = fakeDrive([], { links: { x: 'reader' } });
  assert.equal((await openForLinkEditing(viewOnly.drive, 'x', [0, 0])).restored, true);
  assert.equal(viewOnly.links.x, 'writer');
  const open = fakeDrive([], { links: { x: 'writer' } });
  assert.deepEqual(await openForLinkEditing(open.drive, 'x', [0, 0]), { open: true, restored: false, error: null });
  assert.equal(open.shared.length, 0);
  assert.equal((await openForLinkEditing(fakeDrive([], { ignoreSharing: true }).drive, 'x', [0, 0])).open, false);
});

test('the hourly check opens closed folders again, leaves deleted ones, and fails on one Google refuses', async (t) => {
  let since: unknown;
  const rows = [{ folder_id: 'ok', company_name: 'Open Co' }, { folder_id: 'closed', company_name: 'Closed Co' }, { folder_id: 'binned', company_name: 'Binned Co' }, { folder_id: 'gone', company_name: 'Gone Co' }];
  t.mock.method(pool, 'query', async (sql: string, params?: unknown[]) => {
    if (!/SELECT drive_folder_id AS folder_id/.test(String(sql))) return { rows: [], rowCount: 0 };
    since = params?.[0];
    return { rows, rowCount: rows.length };
  });
  const folders = () => [{ id: 'ok', name: 'a', parent: 'r' }, { id: 'closed', name: 'b', parent: 'r' }, { id: 'binned', name: 'c', parent: 'r', trashed: true }];
  const good = fakeDrive(folders(), { links: { ok: 'writer' } });
  assert.deepEqual(await checkCompanyDocsFolders({ drive: good.drive, waits: [0, 0] }), { checked: 2, reopened: ['Closed Co'], removed: 2, errors: [] });
  assert.equal(good.links.closed, 'writer');
  assert.ok(!('r' in good.links), 'the folder above is never shared');
  assert.equal(since, '2027-01-02T11:41:00+08:00', 'the private folders of older forms are never opened');
  const refused = await checkCompanyDocsFolders({ drive: fakeDrive(folders(), { links: { ok: 'writer' }, refuseSharing: true }).drive, waits: [0, 0] });
  assert.deepEqual(refused.errors, ['Closed Co: sharing is not allowed']);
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
