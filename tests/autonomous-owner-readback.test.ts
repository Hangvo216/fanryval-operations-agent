import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadDbRecords, normalizeReviewRecord, ownerOperationsPort } from '../backend/autonomous-owner.ts';
import type { AgentConfig } from '../backend/config.ts';

const review = {
  youtube_id: 'video-1', artist_id: 'artist-1', artist_name: 'Artist', video_title: 'Video',
  channel_name: 'channel', published_at: '2026-12-04T00:00:00Z', view_count: 123,
  first_seen_date: '2026-12-04', last_checked_date: '2026-12-05', duration: 187,
  source_type: 'skipped_new', review_status: 'pending',
};

test('database loader selects actual review durations and normalizes PostgreSQL timestamps and counts', async () => {
  const calls: string[] = [];
  const client = { async query(sql: string, params: unknown[]) {
    calls.push(sql);
    assert.deepEqual(params, [['video-1']]);
    if (sql.includes('FROM public.songs')) return { rows: [] };
    assert.match(sql, /\bduration\b/);
    return { rows: [{ ...review, view_count: '123', published_at: '2026-12-04 00:00:00+00' }] };
  } };
  const actual = await loadDbRecords(client, ['video-1']);
  assert.equal(calls.length, 2);
  assert.deepEqual(actual, { songs: [], queue: [normalizeReviewRecord(review)] });
});

test('database loader preserves stored song durations for readback', async () => {
  const client = { async query(sql: string) {
    if (sql.includes('FROM public.songs')) {
      assert.match(sql, /\bduration\b/);
      return { rows: [
        { youtube_id: 'video-1', view_count: '123', duration: 187 },
        { youtube_id: 'video-2', view_count: '0', duration: 0 },
        { youtube_id: 'video-3', view_count: null, duration: null },
      ] };
    }
    return { rows: [] };
  } };
  const { songs } = await loadDbRecords(client, ['video-1', 'video-2', 'video-3']);
  assert.deepEqual(songs.map((song: { view_count: number | null; duration: number | null }) => ({
    view_count: song.view_count, duration: song.duration,
  })), [
    { view_count: 123, duration: 187 },
    { view_count: 0, duration: 0 },
    { view_count: null, duration: null },
  ]);
});

test('review comparison accepts equivalent instants but preserves real field differences', () => {
  const expected = normalizeReviewRecord(review);
  for (const published_at of ['2026-12-04 00:00:00+00', '2026-12-04T00:00:00.000Z', '2026-12-03T19:00:00-05:00']) {
    assert.deepEqual(normalizeReviewRecord({ ...review, published_at }), expected);
  }
  for (const change of [
    { published_at: '2026-12-05T00:00:00Z' }, { published_at: null }, { published_at: 'invalid' },
    { duration: null }, { duration: 188 }, { video_title: 'Changed' }, { review_status: 'keep' },
    { view_count: 124 }, { artist_id: 'other' },
  ]) assert.notDeepEqual(normalizeReviewRecord({ ...review, ...change }), expected);
  assert.equal(normalizeReviewRecord(null), null);
});

test('database loader preserves null and zero durations and does not query empty selections', async () => {
  const client = { async query(sql: string) {
    if (sql.includes('FROM public.songs')) return { rows: [] };
    return { rows: [{ ...review, duration: null, view_count: null }, { ...review, youtube_id: 'video-2', duration: 0 }] };
  } };
  const { queue } = await loadDbRecords(client, ['video-1', 'video-2']);
  assert.equal(queue[0].duration, null);
  assert.equal(queue[0].view_count, null);
  assert.equal(queue[1].duration, 0);
  assert.deepEqual(await loadDbRecords({ query() { throw new Error('Unexpected query'); } }, []), { songs: [], queue: [] });
});

test('owner readback accepts saved ISO plans and still rejects missing rows and changed durations', async t => {
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-readback-'));
  t.after(() => fs.rmSync(checkout, { recursive: true, force: true }));
  const pgFile = path.join(checkout, 'node_modules/pg/esm/index.mjs');
  fs.mkdirSync(path.dirname(pgFile), { recursive: true });
  fs.writeFileSync(pgFile, `export class Client {
    async connect() {} async end() {}
    async query(sql, params) {
      if (sql === 'SELECT current_database() AS db') return { rows: [{ db: 'postgres' }] };
      if (sql.includes('FROM public.songs')) return { rows: params[0].includes('video-2')
        ? [${JSON.stringify({ youtube_id: 'video-2', artist_id: 'artist-1', title: 'Song', release_date: '2026-12-04', view_count: 123, first_seen_date: null, last_checked_date: null, duration: 264 })}]
        : [] };
      if (sql.includes('FROM public.youtube_song_review_queue')) return { rows: params[0].includes('video-1')
        ? [${JSON.stringify({ ...review, published_at: '2026-12-04 00:00:00+00' })}]
        : [] };
      throw new Error('Unexpected SQL');
    }
  }`);
  const contractFile = path.join(checkout, 'scripts/lib/song-import-contract.js');
  fs.mkdirSync(path.dirname(contractFile), { recursive: true });
  fs.writeFileSync(path.join(checkout, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(contractFile, `export function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }`);
  const owner = ownerOperationsPort({ importer: { checkout } } as AgentConfig, { target: 'local' });
  const payload = (after: unknown) => ({ plan: { artists: [{ videoIds: ['video-1'], effects: [{
    youtube_id: 'video-1', before: { song: null, review: null }, after: { song: null, review: after }, unchanged: false,
  }] }] } });
  assert.deepEqual(await owner.readback(payload(review), 'readback-only'), { created: 1, updated: 0 });
  await assert.rejects(owner.readback(payload({ ...review, duration: 188 }), 'readback-only'), /READBACK_MISMATCH/);
  await assert.rejects(owner.readback(payload(null), 'readback-only'), /READBACK_MISMATCH/);
  const staleSnapshotSong = {
    youtube_id: 'video-2', artist_id: 'artist-1', title: 'Song', release_date: '2026-12-04',
    view_count: 123, first_seen_date: null, last_checked_date: null, duration: null,
  };
  const unchangedPayload = { plan: { artists: [{ videoIds: ['video-2'], effects: [{
    youtube_id: 'video-2', action: 'skip_existing_song', before: { song: staleSnapshotSong, review: null },
    after: { song: staleSnapshotSong, review: null }, unchanged: true,
  }] }] } };
  assert.deepEqual(await owner.readback(unchangedPayload, 'readback-only'), { created: 0, updated: 0 });
});

test('owner readback enforces read-only connection and accepts post-commit review_status transitions', async t => {
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-readback-transition-'));
  t.after(() => fs.rmSync(checkout, { recursive: true, force: true }));
  const pgFile = path.join(checkout, 'node_modules/pg/esm/index.mjs');
  fs.mkdirSync(path.dirname(pgFile), { recursive: true });
  fs.writeFileSync(pgFile, `export const seenClientOptions = [];
  export class Client {
    constructor(opts) { seenClientOptions.push(opts); }
    async connect() {} async end() {}
    async query(sql, params) {
      if (sql === 'SELECT current_database() AS db') return { rows: [{ db: 'postgres' }] };
      if (sql.includes('FROM public.songs')) return { rows: [] };
      if (sql.includes('FROM public.youtube_song_review_queue')) {
        if (params[0].includes('video-delete')) return { rows: [{ ...${JSON.stringify(review)}, youtube_id: 'video-delete', review_status: 'delete' }] };
        if (params[0].includes('video-keep')) return { rows: [{ ...${JSON.stringify(review)}, youtube_id: 'video-keep', review_status: 'keep' }] };
        if (params[0].includes('video-invalid')) return { rows: [{ ...${JSON.stringify(review)}, youtube_id: 'video-invalid', review_status: 'invalid' }] };
      }
      throw new Error('Unexpected SQL');
    }
  }`);
  const contractFile = path.join(checkout, 'scripts/lib/song-import-contract.js');
  fs.mkdirSync(path.dirname(contractFile), { recursive: true });
  fs.writeFileSync(path.join(checkout, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(contractFile, `export function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }`);
  const owner = ownerOperationsPort({ importer: { checkout } } as AgentConfig, { target: 'local' });
  const payload = (id: string, after: unknown) => ({ plan: { artists: [{ videoIds: [id], effects: [{
    youtube_id: id, before: { song: null, review: null }, after: { song: null, review: after }, unchanged: false,
  }] }] } });

  assert.deepEqual(await owner.readback(payload('video-delete', { ...review, youtube_id: 'video-delete' }), 'readback-only'), { created: 1, updated: 0 });
  assert.deepEqual(await owner.readback(payload('video-keep', { ...review, youtube_id: 'video-keep' }), 'readback-only'), { created: 1, updated: 0 });

  await assert.rejects(owner.readback(payload('video-delete', { ...review, youtube_id: 'video-delete', duration: 999 }), 'readback-only'), /READBACK_MISMATCH/);
  await assert.rejects(owner.readback(payload('video-delete', { ...review, youtube_id: 'video-delete', review_status: 'keep' }), 'readback-only'), /READBACK_MISMATCH/);
  await assert.rejects(owner.readback(payload('video-invalid', { ...review, youtube_id: 'video-invalid' }), 'readback-only'), /READBACK_MISMATCH/);

  const pgMod = await import(new URL(`file:///${pgFile.replace(/\\/g, '/')}`).href);
  assert.ok(pgMod.seenClientOptions.length > 0);
  assert.ok(pgMod.seenClientOptions.every((opts: { options?: string }) => opts.options === '-c default_transaction_read_only=on'));

  const sourcePlan = {
    plan: {
      request: {
        files: [
          { sourceType: 'master', rows: [{ youtube_id: 'video-keep' }] },
          { sourceType: 'skipped_new', rows: [{ youtube_id: 'video-delete' }] },
        ],
      },
      artists: [
        {
          fileIndexes: [0, 1],
          videoIds: ['video-keep', 'video-delete'],
          effects: [
            { youtube_id: 'video-keep', before: { song: null, review: null }, after: { song: null, review: { ...review, youtube_id: 'video-keep' } }, unchanged: false },
            { youtube_id: 'video-delete', before: { song: null, review: null }, after: { song: null, review: { ...review, youtube_id: 'video-delete' } }, unchanged: false },
          ],
        },
      ],
    },
  };
  assert.deepEqual(await owner.readback(sourcePlan, 'readback-only'), {
    created: 2,
    updated: 0,
    createdBySource: { master: 1, skipped_new: 1 },
  });
});
