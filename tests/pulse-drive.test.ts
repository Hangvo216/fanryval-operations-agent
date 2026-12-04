import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JWT } from 'google-auth-library';
import { pulseDrive } from '../backend/pulse-drive.ts';

test('Drive moves use parent updates and safely recognize an already completed move', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-drive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'secrets'));
  fs.writeFileSync(path.join(root, 'secrets', 'pulse-drive-service-account.json'), JSON.stringify({
    type: 'service_account', client_email: 'fixture@example.test', private_key: 'fixture-only',
  }));
  t.mock.method(JWT.prototype, 'getAccessToken', async function (this: JWT) {
    assert.deepEqual(this.scopes, ['https://www.googleapis.com/auth/drive']);
    return { token: 'fixture-token' };
  });
  let parents = ['source'];
  let patches = 0;
  let validFolder = true;
  t.mock.method(globalThis, 'fetch', async (input: URL, options: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://www.googleapis.com');
    if (url.pathname.endsWith('/processed')) {
      return Response.json({ id: 'processed', mimeType: validFolder
        ? 'application/vnd.google-apps.folder' : 'text/plain' });
    }
    assert.equal(url.pathname, '/drive/v3/files/file');
    if (options.method === 'PATCH') {
      patches++;
      assert.equal(url.searchParams.get('addParents'), 'processed');
      assert.equal(url.searchParams.get('removeParents'), 'source');
      assert.equal(url.searchParams.get('supportsAllDrives'), 'true');
      parents = ['processed'];
      return Response.json({ id: 'file', parents });
    }
    return Response.json({ parents, trashed: false });
  });
  const drive = await pulseDrive('source', root, 'processed');
  await drive.moveToProcessed('file', 'processed');
  await drive.moveToProcessed('file', 'processed');
  assert.equal(patches, 1);
  parents = ['elsewhere'];
  await assert.rejects(drive.moveToProcessed('file', 'processed'), { code: 'PULSE_DRIVE_SOURCE_PARENT_CHANGED' });
  validFolder = false;
  await assert.rejects(drive.moveToProcessed('file', 'processed'), { code: 'PULSE_DRIVE_INVALID_PROCESSED_FOLDER' });
  await assert.rejects(drive.moveToProcessed('file', 'other'), { code: 'PULSE_PROCESSED_FOLDER_NOT_CONFIGURED' });
  assert.equal(patches, 1);
});
