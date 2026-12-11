import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { digest } from '../backend/marketing-contract.ts';
import { inspectionShape } from '../backend/fan-card-inspection-wire.ts';

test('validates the YCI inspection fixture and preserves the v1 manifest seal', () => {
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/fan-card-inspection-v1.json', import.meta.url), 'utf8'));
  const { metadata_sha256, ...inspection } = inspectionShape(fixture.inspection);
  assert.equal(digest(inspection), metadata_sha256);
  const { manifest_sha256, ...manifest } = fixture.manifest;
  assert.equal(digest(manifest), manifest_sha256);
  assert.equal(inspection.manifest_sha256, manifest_sha256);
  assert.deepEqual(inspection.items.map(({ asset_id, content_sha256 }) => [asset_id, content_sha256]),
    manifest.items.map(({ asset_id, content_sha256 }: { asset_id: string; content_sha256: string }) => [asset_id, content_sha256]));
  assert.throws(() => inspectionShape({ ...inspection, metadata_sha256, unredacted: {} }));
  const modified = structuredClone(fixture.inspection);
  modified.items[0].metrics.metric_version = '2';
  assert.throws(() => inspectionShape(modified));
});
