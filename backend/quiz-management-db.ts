import path from 'node:path';
import { createRequire } from 'node:module';
import type { AgentConfig } from './config.ts';
import { resolveDatabaseUrl, databaseTargetIdentity } from './database-target.ts';
import { hash, payloadFields, payloadHash } from './quiz-management-model.ts';
import type { Artist, Payload, ProductionQuestion, Quiz, Snapshot } from './quiz-management-model.ts';
import type { Target } from './checkpoint.ts';

interface QuizClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  on(event: 'error', listener: () => void): void;
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
}

export function quizDatabaseTarget(config: AgentConfig, target: Target) {
  const url = resolveDatabaseUrl(config, target);
  if (!url) throw Error('QUIZ_DATABASE_TARGET_NOT_CONFIGURED');
  return { url, identity: hash(databaseTargetIdentity(url)) };
}

export function safeDatabaseError(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  if (typeof code === 'string' && /^[A-Z0-9_]{5,40}$/.test(code)) return code;
  return message && /^QUIZ_[A-Z0-9_]+$/.test(message) ? message : 'QUIZ_OPERATION_FAILED';
}

export async function connectQuizDatabase(config: AgentConfig, url: string) {
  let Client: new (options: Record<string, unknown>) => QuizClient;
  try {
    // The MH checkout owns the PostgreSQL client and connection configuration.
    const require = createRequire(path.resolve(config.importer.checkout, 'package.json'));
    ({ Client } = require('pg'));
  } catch {
    throw Error('QUIZ_MH_PG_NOT_INSTALLED');
  }
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 10_000, query_timeout: 50_000 });
  client.on('error', () => {});
  try {
    await client.connect();
    return client;
  } catch (error) {
    await client.end().catch(() => {});
    throw Error(safeDatabaseError(error));
  }
}

const catalogTables = "'public.artists'::regclass, 'public.artist_quizzes'::regclass, 'public.quiz_questions'::regclass";

async function verifyAccess(client: QuizClient, writing: boolean) {
  const result = await client.query<{ full_scan: boolean; safe_insert: boolean }>(
    "SELECT count(*) = 3 AND bool_and(c.relkind = 'r' AND NOT row_security_active(c.oid)) AS full_scan, "
    + "NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.quiz_questions'::regclass "
    + "AND NOT tgisinternal AND tgenabled <> 'D') "
    + "AND NOT EXISTS (SELECT 1 FROM pg_rewrite WHERE ev_class = 'public.quiz_questions'::regclass AND ev_enabled <> 'D') "
    + "AND NOT EXISTS (SELECT 1 FROM pg_inherits WHERE inhparent IN (" + catalogTables + ")) AS safe_insert "
    + "FROM pg_class AS c WHERE c.oid IN (" + catalogTables + ")",
  );
  if (!result.rows[0]?.full_scan) throw Error('QUIZ_DB_COMPLETE_VISIBILITY_REQUIRED');
  if (writing && !result.rows[0].safe_insert) throw Error('QUIZ_DB_INSERT_SIDE_EFFECTS_UNVERIFIED');
}

export async function beginQuizTransaction(client: QuizClient, writing: boolean) {
  await client.query(writing ? 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
    : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await client.query("SET LOCAL search_path = pg_catalog, public");
  await client.query("SET LOCAL statement_timeout = '30s'");
  await client.query("SET LOCAL idle_in_transaction_session_timeout = '45s'");
  if (writing) {
    await client.query("SET LOCAL lock_timeout = '3s'");
    // This prevents a concurrent quiz reassignment or question INSERT between read and write,
    // including writers that do not participate in this agent's protocol.
    await client.query('LOCK TABLE public.artist_quizzes IN SHARE MODE');
    await client.query('LOCK TABLE public.quiz_questions IN SHARE ROW EXCLUSIVE MODE');
  }
  await verifyAccess(client, writing);
}

export async function readQuizSnapshot(client: QuizClient): Promise<Snapshot> {
  const artists = await client.query<Artist>('SELECT id, name, slug FROM public.artists ORDER BY id');
  const quizzes = await client.query<Quiz>('SELECT id, artist_id FROM public.artist_quizzes ORDER BY id');
  const questions = await client.query<ProductionQuestion>(
    'SELECT q.*, quiz.artist_id FROM public.quiz_questions AS q '
      + 'LEFT JOIN public.artist_quizzes AS quiz ON q.quiz_id = quiz.id ORDER BY q.created_at NULLS LAST, q.id',
  );
  return { artists: artists.rows, quizzes: quizzes.rows, questions: questions.rows };
}

export async function insertQuizQuestion(client: QuizClient, id: string, quizId: string, payload: Payload) {
  const values = payloadFields.map(key => key === 'options_vi' || key === 'options_en'
    ? JSON.stringify(payload[key]) : payload[key] ?? null);
  const result = await client.query<ProductionQuestion>(
    'INSERT INTO public.quiz_questions (id, quiz_id, ' + payloadFields.join(', ') + ') '
    + 'VALUES (' + [id, quizId, ...values].map((_, index) => '$' + (index + 1)).join(', ') + ') RETURNING *',
    [id, quizId, ...values],
  );
  const row = result.rows[0];
  if (!row || row.id !== id || row.quiz_id !== quizId || payloadHash(row) !== payloadHash(payload)) {
    throw Error('QUIZ_INSERT_RETURNING_MISMATCH');
  }
}
