import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
const get = flag => args[args.indexOf(flag) + 1];
const operation = args[2];
const workspace = get('--workspace');
const stateFile = path.join(workspace, 'fixture.json');
const fixture = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const { local, journal, folder, source, counters } = fixture;
const expected = local.manifest.items[0];
const final = journal.items[0].final_decision;
const zone = final === 'keep' ? 'approved' : 'rejected';
const mapped = `${zone}/${expected.artist_key}/cutout2.webp`;
const publicPath = `${expected.artist_key}/cutout2.webp`;
const absolute = relative => path.join(workspace, relative);
const identity = { asset_id: expected.asset_id, content_sha256: expected.content_sha256 };
const dry = args.includes('--dry-run');
function save() { fs.writeFileSync(stateFile, JSON.stringify(fixture)); }
function result(fields) {
  console.log(JSON.stringify({ batch_id: local.manifest.batch_id, contract_version: local.manifest.contract_version,
    operation, status: dry ? 'dry_run' : 'completed', ...(dry ? { dry_run: true } : {}), ...fields }));
}
function fileSha(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
}
if (process.env.CUTOUT_REVIEW_WORKER_TOKEN_LOCAL_TEST) throw Error('Worker secret leaked into YCI subprocess');
switch (operation) {
  case 'review-export':
    if (get('--folder') !== folder) throw Error('Wrong selected folder');
    result({ local_manifest: local, upload_manifest: local.manifest, selected: 1, excluded_counts: { unregistered_needs_intake: 1 } });
    break;
  case 'review-import': {
    const archive = JSON.parse(fs.readFileSync(get('--journal'), 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(get('--manifest'), 'utf8'));
    if (archive.journal_sha256 !== journal.journal_sha256 || manifest.local_manifest_sha256 !== local.local_manifest_sha256
      || fixture.stale || fileSha(absolute(fixture.moved ? mapped : source)) !== expected.content_sha256) throw Error('Stale import');
    const action = fixture.imported ? 'already_imported' : dry ? 'would_import' : 'imported';
    if (!dry) {
      fixture.imported = true;
      counters.import++;
      save();
      if (counters.import === 1 && fixture.interruptImport) process.exit(2);
    }
    result({ imported: Number(action === 'imported'), already_imported: Number(action === 'already_imported'),
      items: [{ ...identity, source_rel_path: source, local_review_id: 41, decision: final, result: action }] });
    break;
  }
  case 'review-apply': {
    if (!fixture.imported || dry) throw Error('Unexpected move');
    const action = fixture.moved ? 'already_applied' : 'moved';
    if (!fixture.moved) {
      copy(absolute(source), absolute(mapped));
      fs.unlinkSync(absolute(source));
    }
    fixture.moved = true;
    counters.move++;
    save();
    if (counters.move === 1 && fixture.interruptMove) process.exit(2);
    result({ moved: Number(action === 'moved'), already_applied: Number(action === 'already_applied'),
      items: [{ ...identity, decision: final, review_id: 41, result: action, dest_rel_path: mapped, source_rel_path: source }] });
    break;
  }
  case 'review-status':
    if (!fixture.imported) throw Error('Batch not imported');
    result({ batch: { batch_id: journal.batch_id, journal_sha256: journal.journal_sha256,
      manifest_sha256: journal.manifest_sha256, local_manifest_sha256: local.local_manifest_sha256 },
    items: [{ ...identity, decision: final, final_review_id: 41, move_state: fixture.moved ? 'complete' : 'pending_apply',
      dest_rel_path: fixture.moved ? mapped : null, current_rel_path: fixture.moved ? mapped : source }] });
    break;
  case 'publish': {
    if (!fixture.moved) throw Error('Not organized');
    const dst = path.join(get('--dest'), publicPath);
    const existing = fs.existsSync(dst);
    if (final === 'keep' && existing && fileSha(dst) !== expected.content_sha256) throw Error('Destination conflict');
    const action = existing ? 'already_identical' : dry ? 'would_publish' : 'published';
    if (!dry) {
      if (final === 'keep' && !existing) copy(absolute(mapped), dst);
      counters.publish++;
      save();
      if (counters.publish === 1 && fixture.interruptPublish) process.exit(2);
    }
    result({ published: Number(final === 'keep' && action === 'published'),
      already_identical: Number(final === 'keep' && action === 'already_identical'),
      items: final === 'keep' ? [{ ...identity, source_rel_path: mapped, dest_rel_path: publicPath,
        dest_sha256: action === 'would_publish' ? null : expected.content_sha256, result: action }] : [] });
    break;
  }
  default: throw Error('Unexpected operation ' + operation);
}
