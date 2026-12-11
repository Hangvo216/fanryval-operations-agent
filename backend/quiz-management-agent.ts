import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { acquireScopeLock, atomicWriteFile } from './checkpoint.ts';
import type { Target } from './checkpoint.ts';
import { AgentError, resolvePhysical, storagePaths } from './config.ts';
import type { AgentConfig } from './config.ts';
import { beginQuizTransaction, connectQuizDatabase, insertQuizQuestion, quizDatabaseTarget,
  readQuizSnapshot, safeDatabaseError } from './quiz-management-db.ts';
import { compare, decisionKey, object, payloadHash, resolveArtist, uuid, validatePayload } from './quiz-management-model.ts';
import type { Decision, Master, Payload, Snapshot, SourceRef } from './quiz-management-model.ts';
import { quizInventory, reconcileQuiz, sourceKey, supersededVersions } from './quiz-management-reconcile.ts';
import type { ReviewedPairs } from './quiz-management-reconcile.ts';
import { discoverSources, readSource } from './quiz-management-sources.ts';
import type { SourceDocument } from './quiz-management-sources.ts';
import { buildQuizPreparation, saveQuizPreparation } from './quiz-preparation.ts';

type Operation = 'audit' | 'prepare' | 'import' | 'status';
export interface QuizOptions {
  operation: Operation;
  target: Target;
  roots: string[];
  decisionsFile?: string;
  artistMapFile?: string;
}

type Result = 'planned' | 'inserted' | 'skipped_duplicate' | 'blocked' | 'failed';
interface Outcome {
  source: SourceRef;
  artistId?: string;
  canonicalId?: string;
  fingerprint: string;
  quizId?: string;
  productionId?: string;
  result: Result;
  reason: string;
  verified?: boolean;
}

interface Batch {
  schemaVersion: 1;
  batchId: string;
  startAt: string;
  endAt?: string;
  target: Target;
  targetIdentity: string;
  sources: { filename: string; sha256: string; issues: string[] }[];
  outcomes: Outcome[];
}

const now = () => new Date().toISOString();
const entries = (directory: string) => fs.existsSync(directory) ? fs.readdirSync(directory) : [];
const read = <T>(filename: string): T => JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
const save = (filename: string, value: unknown) => atomicWriteFile(filename, JSON.stringify(value, null, 2) + '\n');

function privatePath(base: string, ...parts: string[]) {
  const filename = path.join(base, ...parts);
  if (path.relative(filename, resolvePhysical(filename))) throw Error('QUIZ_UNSAFE_STATE_PATH');
  return filename;
}

function journal(directory: string, event: string, record: object) {
  const file = privatePath(directory, event + '.json');
  if (fs.existsSync(file)) throw Error('QUIZ_JOURNAL_EVENT_EXISTS');
  save(file, record);
}

function summarize(outcomes: Outcome[]) {
  const count = (result: Result) => outcomes.filter(row => row.result === result).length;
  return {
    received: outcomes.length,
    inserted: count('inserted'),
    skippedDuplicate: count('skipped_duplicate'),
    blocked: count('blocked'),
    failed: count('failed'),
    verified: outcomes.filter(row => row.verified).length,
  };
}

function finishBatch(directory: string, batch: Batch, error?: string) {
  const counts = summarize(batch.outcomes);
  const issues = Boolean(error || counts.failed || counts.blocked || batch.sources.some(source => source.issues.length));
  const state = issues ? (counts.inserted || counts.skippedDuplicate ? 'partially_completed' : 'failed')
    : counts.inserted ? 'completed' : 'no_changes';
  const final = { ...batch, endAt: now(), state, counts, ...(error ? { error } : {}) };
  journal(directory, 'final', final);
  return { batchId: batch.batchId, target: batch.target, state, counts, ...(error ? { error } : {}) };
}

function readDecisions(filename: string | undefined): ReviewedPairs {
  if (!filename) return new Map();
  const raw = read<unknown>(filename);
  if (!Array.isArray(raw)) throw Error('QUIZ_INVALID_REVIEW_DECISIONS');
  const decisions: ReviewedPairs = new Map();
  for (const { artistId, fingerprints, decision, preferredFingerprint } of raw as Decision[]) {
    if (!uuid.test(artistId) || !Array.isArray(fingerprints) || fingerprints.length !== 2
      || fingerprints[0] === fingerprints[1] || !fingerprints.every(item => /^[a-f0-9]{64}$/.test(item))
      || !['same_fact', 'distinct', 'prefer_version'].includes(decision)
      || (decision === 'prefer_version' ? !fingerprints.includes(preferredFingerprint ?? '')
        : preferredFingerprint !== undefined)) throw Error('QUIZ_INVALID_REVIEW_DECISIONS');
    const key = decisionKey(artistId.toLowerCase(), fingerprints);
    if (decisions.has(key)) throw Error('QUIZ_DUPLICATE_REVIEW_DECISIONS');
    decisions.set(key, { artistId: artistId.toLowerCase(), fingerprints, decision, preferredFingerprint });
  }
  return decisions;
}

function planImport(snapshot: Snapshot, reconciliation: ReturnType<typeof reconcileQuiz>, previous: Master[],
  selected: SourceDocument[], decisions: ReviewedPairs, historicalBatches: Batch[]) {
  const planned = new Map<Outcome, Payload>();
  const included = new Map<string, Outcome>();
  const byId = new Map(snapshot.questions.map(question => [question.id, question]));
  const outcomes: Outcome[] = [];
  const priorWrites = new Map(historicalBatches.flatMap(batch => batch.outcomes.filter(row =>
    (row.result === 'inserted' && row.verified) || row.reason === 'insert_readback_mismatch')
    .map(row => [row.artistId + ':' + row.fingerprint, row] as const)));
  const partialSources = new Set(selected.filter(doc => doc.issues.length).map(doc => doc.filename));
  for (const source of selected.flatMap(doc => doc.questions)) {
    const fingerprint = payloadHash(source.payload);
    const question = reconciliation.bySource.get(sourceKey(source.ref));
    const { artistId, reason } = resolveArtist(source, snapshot, byId);
    const outcome: Outcome = {
      source: source.ref, fingerprint, artistId, canonicalId: question?.id,
      result: 'blocked', reason: 'unclassified',
    };
    outcomes.push(outcome);
    const duplicate = (duplicateReason: string, productionId?: string) => {
      Object.assign(outcome, { result: 'skipped_duplicate', reason: duplicateReason, productionId, verified: Boolean(productionId) });
    };
    if (!artistId || !question) {
      outcome.reason = reason ?? 'unmapped_question';
      continue;
    }
    if (partialSources.has(source.ref.filename)) {
      outcome.reason = 'source_document_has_parse_findings';
      continue;
    }
    const partial = validatePayload(source.payload);
    if (source.issue || !partial) {
      outcome.reason = source.issue ?? 'invalid_source_payload';
      continue;
    }
    if (!source.approved) {
      outcome.reason = 'source_approval_missing';
      continue;
    }
    if (question.productionIds.length) {
      const live = question.versions.filter(version => version.productionId);
      const classifications = live.map(version => {
        const stored = validatePayload(version.payload);
        return {
          version,
          relation: stored ? compare(partial, stored, decisions.get(decisionKey(artistId, [fingerprint, version.fingerprint]))?.decision) : undefined,
        };
      });
      const matched = classifications.find(entry => ['exact_duplicate', 'confirmed_semantic_duplicate'].includes(entry.relation ?? ''));
      const conflicting = classifications.some(entry => ['conflicting_version', 'conflicting_answer'].includes(entry.relation ?? ''));
      if (matched && !conflicting && !question.findings.some(finding =>
        ['multiple_canonical_matches', 'invalid_production_match'].includes(finding.reason))) {
        duplicate(matched.relation!, matched.version.productionId);
      } else {
        outcome.reason = 'production_version_discrepancy';
        outcome.productionId = question.productionIds[0];
      }
      continue;
    }
    if (supersededVersions(artistId, question.versions, decisions).has(fingerprint)) {
      outcome.reason = 'superseded_source_version';
      continue;
    }
    if (question.status === 'blocked') {
      const blocker = question.findings.find(finding => !['exact_duplicate', 'confirmed_semantic_duplicate'].includes(finding.reason));
      outcome.reason = blocker?.reason ?? 'unresolved_master_question';
      continue;
    }
    const payload = validatePayload(source.payload, true);
    if (!payload) {
      outcome.reason = 'incomplete_import_payload';
      continue;
    }
    const historical = previous.find(master => master.artistId === artistId)?.questions.find(old =>
      (old.productionIds.length || old.historicalProductionIds?.length) && old.versions.some(version => {
        const saved = validatePayload(version.payload);
        return saved && (version.fingerprint === fingerprint
          || compare(payload, saved, decisions.get(decisionKey(artistId, [fingerprint, version.fingerprint]))?.decision));
      }));
    const recordedWrite = priorWrites.get(artistId + ':' + fingerprint);
    if (historical || recordedWrite) {
      outcome.reason = 'historically_imported_question_missing_or_changed';
      outcome.productionId = historical?.productionIds[0] ?? historical?.historicalProductionIds?.[0] ?? recordedWrite?.productionId;
      continue;
    }
    const choices = snapshot.quizzes.filter(quiz => quiz.artist_id === artistId
      && (!source.quizId || quiz.id === source.quizId.toLowerCase()));
    if (choices.length !== 1) {
      outcome.reason = choices.length ? 'multiple_artist_quizzes' : 'no_existing_artist_quiz';
      continue;
    }
    const prior = included.get(question.id);
    if (prior) {
      // Verification inherits the primary row's committed result.
      duplicate('duplicate_in_batch', prior.productionId);
      outcome.verified = false;
      continue;
    }
    outcome.quizId = choices[0]!.id;
    outcome.productionId = randomUUID();
    outcome.result = 'planned';
    outcome.reason = 'unique_approved_question';
    included.set(question.id, outcome);
    planned.set(outcome, payload);
  }
  return { outcomes, planned };
}

function verifyBatch(batch: Batch, snapshot: Snapshot, unknownCommit: boolean) {
  const live = new Map(snapshot.questions.map(row => [row.id, row]));
  for (const outcome of batch.outcomes) {
    if (outcome.result === 'inserted') {
      const row = live.get(outcome.productionId!);
      outcome.verified = row?.artist_id === outcome.artistId && row?.quiz_id === outcome.quizId
        && payloadHash(row) === outcome.fingerprint;
      if (!outcome.verified) {
        outcome.result = 'failed';
        outcome.reason = unknownCommit && !row ? 'insert_not_present_after_reconciliation' : 'insert_readback_mismatch';
      }
    }
    if (outcome.result === 'skipped_duplicate' && outcome.reason === 'duplicate_in_batch') {
      const primary = batch.outcomes.find(candidate => candidate.productionId === outcome.productionId && candidate !== outcome
        && candidate.reason !== 'duplicate_in_batch' && candidate.verified);
      outcome.verified = Boolean(primary);
      if (!primary) {
        outcome.result = 'failed';
        outcome.reason = 'primary_question_not_verified';
      }
    }
  }
}

function priorBatches(base: string, identity: string, snapshot: Snapshot, recoverAbsent: boolean) {
  const batches: { record: Batch; directory: string; open: boolean }[] = [];
  for (const id of entries(path.join(base, 'history')).filter(item => uuid.test(item))) {
    const directory = privatePath(base, 'history', id);
    const final = privatePath(directory, 'final.json');
    const prepared = privatePath(directory, 'precommit.json');
    const started = privatePath(directory, 'started.json');
    const complete = fs.existsSync(final);
    if (!complete && !recoverAbsent) continue;
    if (!complete && !fs.existsSync(prepared) && !fs.existsSync(started)) continue;
    const record = read<Batch>(complete ? final : fs.existsSync(prepared) ? prepared : started);
    if (record.targetIdentity !== identity) throw Error('QUIZ_STATE_DATABASE_CHANGED');
    if (!complete) verifyBatch(record, snapshot, true);
    batches.push({ record, directory, open: !complete });
  }
  return batches;
}

function publish(base: string, id: string, target: Target, snapshot: Snapshot, archive: SourceDocument[],
  masters: Master[], decisions: ReviewedPairs, batches: Batch[]) {
  const reconciledAt = now();
  const reconciled = reconcileQuiz(snapshot, archive.flatMap(doc => doc.questions), masters, decisions, reconciledAt);
  const byProduction = new Map([...reconciled.masters.values()].flatMap(master => master.questions
    .flatMap(question => question.productionIds.map(productionId => [productionId, { master, question }] as const))));
  for (const batch of batches) {
    for (const row of batch.outcomes) {
      if (row.result !== 'inserted' || !row.verified) continue;
      const item = byProduction.get(row.productionId!);
      if (!item) continue;
      if (!item.question.batchIds.includes(batch.batchId)) item.question.batchIds.push(batch.batchId);
      const timestamp = batch.endAt ?? reconciledAt;
      if (timestamp > (item.master.lastSuccessfulImportAt ?? '')) item.master.lastSuccessfulImportAt = timestamp;
    }
  }
  const masterDirectory = privatePath(base, 'masters');
  for (const master of masters) {
    const name = master.artistId + '.json';
    const active = privatePath(masterDirectory, name);
    const backup = privatePath(base, 'backups', id, name);
    if (reconciled.masters.has(master.artistId)) save(backup, master);
    else {
      fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
      fs.renameSync(active, backup);
    }
  }
  for (const master of reconciled.masters.values()) save(privatePath(masterDirectory, master.artistId + '.json'), master);
  const inventory = quizInventory(reconciled.masters.values(), snapshot);
  const sources = archive.map(doc => ({ filename: doc.filename, sha256: doc.sha256, format: doc.format,
    questionCount: doc.questions.length, issues: doc.issues, exclusions: doc.exclusions }));
  const counts = {
    artists: reconciled.masters.size,
    catalogArtists: inventory.length,
    sourceDocuments: sources.length,
    productionRecords: snapshot.questions.length,
    unmappedProductionRecords: reconciled.findings.filter(item => item.reason === 'unmapped_production_question').length,
    masterQuestions: inventory.reduce((total, artist) => total + artist.masterCount, 0),
    findings: reconciled.findings.length + sources.reduce((total, source) => total + source.issues.length, 0),
  };
  save(privatePath(base, 'reports', id + '.json'), {
    schemaVersion: 1, id, target, reconciledAt, counts, sources, findings: reconciled.findings,
  });
  save(privatePath(base, 'inventory.json'), { schemaVersion: 1, id, target, reconciledAt, counts, artists: inventory });
  return counts;
}

export function runQuizManagement(config: AgentConfig, options: QuizOptions) {
  return runQuiz(config, options);
}

// The CLI cannot create this grant. The disposable fixture must prove its identity on
// the same connection before the shared import runner can start a write transaction.
export function runIsolatedQuizImport(config: AgentConfig, options: QuizOptions, fixtureToken: string) {
  if (options.target !== 'local-test' || options.operation !== 'import' || !uuid.test(fixtureToken)) {
    throw new AgentError('QUIZ_ISOLATED_FIXTURE_REQUIRED');
  }
  return runQuiz(config, options, fixtureToken);
}

async function runQuiz(config: AgentConfig, options: QuizOptions, fixtureToken?: string) {
  const { target, operation } = options;
  if (operation === 'import' && ((!fixtureToken && target !== 'production') || !options.roots.length)) {
    throw new AgentError('QUIZ_EXPLICIT_PRODUCTION_AND_SOURCES_REQUIRED');
  }
  if (operation === 'prepare' && !options.roots.length) throw new AgentError('QUIZ_PREPARE_SOURCE_REQUIRED');
  const state = storagePaths(config).stateDirectory;
  const base = path.join(state, 'quiz_management_agent', target);
  if (path.relative(state, resolvePhysical(base)) !== path.relative(state, base)) {
    throw new AgentError('QUIZ_UNSAFE_STATE_PATH');
  }
  const inventoryFile = privatePath(base, 'inventory.json');
  if (operation === 'status') {
    const pendingBatches = entries(privatePath(base, 'history')).filter(id => uuid.test(id)
      && !fs.existsSync(privatePath(base, 'history', id, 'final.json')));
    if (!fs.existsSync(inventoryFile)) return { target, state: 'not_reconciled', pendingBatches };
    const inventory = read<{ counts: object; reconciledAt: string; id: string }>(inventoryFile);
    return { target, state: 'reconciled', counts: inventory.counts, reconciledAt: inventory.reconciledAt,
      lastReportId: inventory.id, pendingBatches };
  }
  const id = randomUUID();
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const lock = acquireScopeLock(privatePath(base, 'run.lock.json'), id);
  const heartbeat = setInterval(() => lock.heartbeat(), 15_000).unref();
  const directory = path.join(base, 'history', id);
  let batch: Batch | undefined;
  let client: Awaited<ReturnType<typeof connectQuizDatabase>> | undefined;
  let precommit = false;
  try {
    const { url, identity } = quizDatabaseTarget(config, target);
    if (fixtureToken) {
      const endpoint = new URL(url);
      if (endpoint.hostname !== '127.0.0.1' || endpoint.pathname !== '/ag_quiz_disposable'
        || !endpoint.port || endpoint.search || process.env.TEST_DATABASE_URL !== url) {
        throw Error('QUIZ_ISOLATED_FIXTURE_REQUIRED');
      }
      client = await connectQuizDatabase(config, url);
      await beginQuizTransaction(client, false);
      const fixture = await client.query(
        'SELECT 1 FROM public.ag_quiz_fixture_identity WHERE token = $1 AND current_database() = $2',
        [fixtureToken, 'ag_quiz_disposable'],
      );
      if (fixture.rows.length !== 1) throw Error('QUIZ_ISOLATED_FIXTURE_REQUIRED');
      await client.query('COMMIT');
    }
    const identityFile = privatePath(base, 'target.json');
    if (fs.existsSync(identityFile) && read<{ identity: string }>(identityFile).identity !== identity) {
      throw Error('QUIZ_STATE_DATABASE_CHANGED');
    }
    if (operation !== 'prepare' && !fs.existsSync(identityFile)) save(identityFile, { identity });
    const mappings = options.artistMapFile ? object(read(options.artistMapFile)) : {};
    const decisionsFile = privatePath(base, 'review-decisions.json');
    const decisions = readDecisions(options.decisionsFile ?? (fs.existsSync(decisionsFile) ? decisionsFile : undefined));
    const selected = discoverSources(options.roots, state).map(filename => readSource(config, filename, mappings));
    if (operation === 'prepare' && !selected.length) throw new AgentError('QUIZ_NO_SOURCE_FILES_DISCOVERED');
    const sourceFile = privatePath(base, 'sources.json');
    const archive = new Map<string, SourceDocument>();
    if (fs.existsSync(sourceFile)) {
      for (const doc of read<SourceDocument[]>(sourceFile)) archive.set(JSON.stringify([doc.filename, doc.sha256]), doc);
    }
    for (const doc of selected) archive.set(JSON.stringify([doc.filename, doc.sha256]), doc);
    const documents = [...archive.values()];
    const masters = entries(privatePath(base, 'masters')).filter(name => name.endsWith('.json') && uuid.test(name.slice(0, -5)))
      .map(name => read<Master>(privatePath(base, 'masters', name)));
    if (operation === 'import') {
      batch = { schemaVersion: 1, batchId: id, startAt: now(), target, targetIdentity: identity,
        sources: selected.map(doc => ({ filename: doc.filename, sha256: doc.sha256, issues: doc.issues })),
        outcomes: selected.flatMap(doc => doc.questions).map(source => ({
          source: source.ref, fingerprint: payloadHash(source.payload), artistId: source.artistId,
          result: 'failed', reason: 'not_evaluated',
        })),
      };
      journal(directory, 'started', batch);
      if (!selected.length) throw Error('QUIZ_NO_SOURCE_FILES_DISCOVERED');
    }

    client ??= await connectQuizDatabase(config, url);
    await beginQuizTransaction(client, operation === 'import');
    let snapshot = await readQuizSnapshot(client);
    if (operation === 'prepare') {
      await client.query('COMMIT');
      const model = reconcileQuiz(snapshot, documents.flatMap(doc => doc.questions), masters, decisions, now());
      const review = buildQuizPreparation(selected, snapshot, model, decisions);
      const draft = saveQuizPreparation(config, target, id, review);
      return { target, state: 'prepared', reportId: id, counts: review.counts, draft };
    }
    const history = priorBatches(base, identity, snapshot, operation === 'import')
      .filter(entry => entry.record.batchId !== id);
    // Persist sources before any commit so crash recovery keeps the original references.
    save(sourceFile, documents);
    if (options.decisionsFile) save(decisionsFile, [...decisions.values()]);
    if (batch) {
      const model = reconcileQuiz(snapshot, documents.flatMap(doc => doc.questions), masters, decisions, now());
      const plan = planImport(snapshot, model, masters, selected, decisions, history.map(entry => entry.record));
      batch.outcomes = plan.outcomes;
      journal(directory, 'planned', batch);
      for (const [row, payload] of plan.planned) {
        await client.query('SAVEPOINT quiz_question_insert');
        try {
          await insertQuizQuestion(client, row.productionId!, row.quizId!, payload);
          row.result = 'inserted';
          row.reason = 'inserted';
        } catch (error) {
          const code = safeDatabaseError(error);
          if (!/^(22|23)[A-Z0-9]{3}$/.test(code)) throw error;
          await client.query('ROLLBACK TO SAVEPOINT quiz_question_insert');
          row.result = 'failed';
          row.reason = code;
        }
        await client.query('RELEASE SAVEPOINT quiz_question_insert');
      }
      journal(directory, 'precommit', batch);
      precommit = true;
    }
    await client.query('COMMIT');
    if (batch) {
      await beginQuizTransaction(client, false);
      snapshot = await readQuizSnapshot(client);
      await client.query('COMMIT');
      verifyBatch(batch, snapshot, false);
    }
    const counts = publish(base, id, target, snapshot, documents, masters, decisions,
      [...history.map(entry => entry.record), ...(batch ? [batch] : [])]);
    for (const old of history.filter(entry => entry.open)) finishBatch(old.directory, old.record, 'recovered_after_interruption');
    if (batch) return { ...finishBatch(directory, batch), reportId: id, inventory: counts };
    return { target, state: 'reconciled', reportId: id, counts };
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => {});
    const code = safeDatabaseError(error);
    if (batch && fs.existsSync(path.join(directory, 'started.json')) && !precommit) {
      for (const row of batch.outcomes) {
        if (row.result === 'planned' || row.result === 'inserted' || (row.result === 'skipped_duplicate' && !row.verified)) {
          row.result = 'failed';
          row.reason = code;
        }
      }
      return finishBatch(directory, batch, code);
    }
    if (precommit) throw new AgentError('QUIZ_BATCH_RECONCILIATION_REQUIRED');
    throw new AgentError(code);
  } finally {
    await client?.end().catch(() => {});
    clearInterval(heartbeat);
    lock.release();
  }
}
