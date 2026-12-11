import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { loadConfig, projectRoot } from '../backend/config.ts';
import { runIsolatedQuizImport, runQuizManagement } from '../backend/quiz-management-agent.ts';
import { beginQuizTransaction, connectQuizDatabase, insertQuizQuestion } from '../backend/quiz-management-db.ts';

const fixtureContainer = process.env.QUIZ_TEST_CONTAINER;
const database = 'ag_quiz_disposable';

test('quiz imports on isolated PostgreSQL', { skip: !fixtureContainer, timeout: 60000 }, async t => {
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  assert.match(docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'), /^npipe:\/\/\/\/\.\/pipe\/dockerDesktopLinuxEngine$/);
  assert.match(fixtureContainer!, /^ag-quiz-remediation-[\w-]+$/);
  const [cont] = JSON.parse(docker('inspect', fixtureContainer!));
  assert(cont.State.Running && cont.HostConfig.AutoRemove && !cont.Mounts.length);
  assert(Object.hasOwn(cont.HostConfig.Tmpfs, '/var/lib/postgresql/data'));
  const binding = cont.NetworkSettings.Ports['5432/tcp'];
  assert.equal(binding.length, 1);
  assert.equal(binding[0].HostIp, '127.0.0.1');
  const url = `postgresql://postgres:quiz_disposable_fixture_only@127.0.0.1:${binding[0].HostPort}/${database}`;
  const previous = process.env.TEST_DATABASE_URL;
  process.env.TEST_DATABASE_URL = url;
  t.after(() => {
    if (previous === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = previous;
  });
  const config = loadConfig(path.join(projectRoot, 'agent.config.json'));
  const root = fs.mkdtempSync(path.join(projectRoot, 'runtime', 'quiz-pg-synthetic-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = (name: string) => ({ ...config, storage: { stateDirectory: path.join(root, name), logDirectory: path.join(root, 'logs') } });
  const observer = await connectQuizDatabase(config, url);
  const external = await connectQuizDatabase(config, url);
  const monitor = await connectQuizDatabase(config, url);
  t.after(async () => { await Promise.all([observer.end(), external.end(), monitor.end()]); });
  const { rows: [identity] } = await observer.query<{ db: string; id: string }>(
    'SELECT current_database() db, system_identifier::text id FROM pg_control_system()');
  assert.equal(identity?.db, database);
  assert.equal(identity?.id, docker('exec', fixtureContainer!, 'psql', '-At', '-U', 'postgres', '-d', database,
    '-c', 'SELECT system_identifier::text FROM pg_control_system()'));
  assert.deepEqual((await observer.query('SHOW data_directory')).rows,[{data_directory:'/var/lib/postgresql/data'}]);
  assert.deepEqual((await observer.query("SELECT to_regclass('public.quiz_questions') AS existing")).rows, [{ existing: null }]);
  docker('exec',fixtureContainer!,'psql','-X','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d',database,'-c',
    'GRANT CREATE ON DATABASE ag_quiz_disposable TO postgres; GRANT CREATE ON SCHEMA public TO postgres;');
  const token = randomUUID();
  const artist = randomUUID(), quiz = randomUUID(), otherQuiz = randomUUID(), existingId = randomUUID();
  const reference = fs.readFileSync(path.join(config.importer.checkout, 'supabase/migrations/20261205011509_mini_quiz_five_question_eligibility.sql'),'utf8');
  const predicate = reference.match(/CREATE FUNCTION private\.mini_quiz_question_is_eligible\([\s\S]*?\n\$\$;/)?.[0];
  assert(predicate);
  await observer.query('CREATE SCHEMA IF NOT EXISTS private');
  await observer.query(predicate);
  await observer.query(`
    CREATE TABLE public.ag_quiz_fixture_identity(token uuid PRIMARY KEY);
    CREATE TABLE public.artists(id uuid PRIMARY KEY, name text NOT NULL, slug text);
    CREATE TABLE public.artist_quizzes(id uuid PRIMARY KEY, artist_id uuid REFERENCES public.artists ON DELETE CASCADE);
    CREATE TABLE public.quiz_questions(
      id uuid PRIMARY KEY, quiz_id uuid NOT NULL REFERENCES public.artist_quizzes ON DELETE CASCADE,
      question_vi text NOT NULL, question_en text NOT NULL, options_vi jsonb NOT NULL, options_en jsonb NOT NULL,
      correct_option integer NOT NULL CHECK (correct_option BETWEEN 0 AND 3), explanation_vi text, explanation_en text,
      level text NOT NULL CHECK (level IN ('easy','medium','hard')), created_at timestamptz DEFAULT now(),
      CHECK (private.mini_quiz_question_is_eligible(question_vi, options_vi, options_en, correct_option)) NOT VALID,
      CHECK (question_en <> 'fail fixture row'));
    ALTER TABLE public.artists ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.artist_quizzes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.quiz_questions ENABLE ROW LEVEL SECURITY;
  `);
  await observer.query('INSERT INTO public.ag_quiz_fixture_identity VALUES ($1)', [token]);
  await observer.query("INSERT INTO public.artists VALUES ($1,'Synthetic artist','synthetic')", [artist]);
  await observer.query('INSERT INTO public.artist_quizzes VALUES ($1,$3),($2,$3)', [quiz,otherQuiz,artist]);
  const scenario = (question_vi: string, question_en: string) => ({
    question_vi,question_en,options_vi:['Một','Hai','Ba','Bốn'],options_en:['One','Two','Three','Four'],correct_option:1,level:'easy',
  });
  const existing = scenario('Album đầu tay của ca sĩ Cỏ phát hành năm nào?', 'When was the first album released?');
  await insertQuizQuestion(observer,existingId,quiz,existing);
  const rows = async () => (await observer.query<{ id: string; quiz_id: string; question_en: string }>(
    'SELECT * FROM public.quiz_questions ORDER BY id')).rows;
  const initial = (await rows())[0];
  const source = (name: string, questions: unknown[]) => {
    const file = path.join(root,name+'.json');
    fs.writeFileSync(file,JSON.stringify({questions}));
    return file;
  };
  const entry = (payload: ReturnType<typeof scenario>, quizId: string | null = quiz, approved = true) =>
    ({artist_id:artist, quiz_id:quizId, approved, payload});
  const options = (file: string) => ({ operation:'import', target:'local-test', roots:[file] } as const);
  function batchResult(result: Awaited<ReturnType<typeof runIsolatedQuizImport>>) {
    assert('batchId' in result);
    return result;
  }
  const run = async (name: string,file: string) => batchResult(await runIsolatedQuizImport(
    context(name),{ ...options(file), roots:[file] },token));
  const history = (name: string, batch: string, event = 'final') => {
    const file = path.join(root,name,'quiz_management_agent','local-test','history',batch,event+'.json');
    return JSON.parse(fs.readFileSync(file,'utf8'));
  };
  const runState = (name: string) => path.join(root,name,'quiz_management_agent','local-test','history');
  const pending = async (name: string) => {
    const result = await runQuizManagement(context(name),{operation:'status',target:'local-test',roots:[]});
    assert('pendingBatches' in result);
    return result.pendingBatches;
  };
  const valid = scenario('Cây sồi có tán lá màu gì?', 'A valid fixture row');
  const invalid = scenario('Con mèo hàng xóm ngồi trên vật nào?', 'fail fixture row');
  const ambiguous = scenario('Album đầu tay ca sĩ Cỏ được ra mắt vào năm bao nhiêu?', 'Which year saw this debut album?');
  const conflict = { ...existing, correct_option: 0 };
  const basic = source('basic',[entry(existing),entry(ambiguous),entry(valid),entry(invalid),entry(conflict),
    entry(scenario('Bình hoa ở bàn nào?', 'Ambiguous destination'),null),
    entry(scenario('Xe đạp ở đâu?', 'Unapproved question'),otherQuiz,false)]);
  await t.test('authorization, scope, precedence, savepoint, readback and repeat', async () => {
    await assert.rejects(runQuizManagement(context('blocked'), {...options(basic),roots:[basic]}),
      /QUIZ_EXPLICIT_PRODUCTION_AND_SOURCES_REQUIRED/);
    await assert.rejects(runIsolatedQuizImport(context('bad-token'), {...options(basic),roots:[basic]},randomUUID()),
      /QUIZ_ISOLATED_FIXTURE_REQUIRED/);
    assert.deepEqual(await rows(),[initial]);
    const first = await run('basic',basic);
    const events = history('basic',first.batchId).outcomes;
    assert.deepEqual(events.map((r: {reason: string})=>r.reason), [
      'exact_duplicate','semantic_candidate','inserted','23514','production_version_discrepancy',
      'multiple_artist_quizzes','source_approval_missing',
    ]);
    assert.equal(events[2].quizId,quiz);
    assert.equal(events[2].verified,true);
    assert.deepEqual(first.counts,{received:7,inserted:1,skippedDuplicate:1,blocked:4,failed:1,verified:2});
    assert.equal((await run('basic',basic)).counts.inserted,0);
    assert.deepEqual((await rows()).find(r=>r.id===existingId),initial);
    const exact = source('exact',[entry(valid)]);
    assert.equal((await run('exact',exact)).counts.skippedDuplicate,1);
    const semantic = scenario('Năm bao nhiêu ca sĩ Cỏ phát hành album đầu tay?', 'In which year was the debut album released?');
    const approvedPair = source('semantic',[entry(semantic)]);
    const decisions = path.join(root,'decisions.json');
    const {payloadHash}=await import('../backend/quiz-management-model.ts');
    fs.writeFileSync(decisions,JSON.stringify([{artistId:artist,fingerprints:[payloadHash(existing),payloadHash(semantic)],decision:'same_fact'}]));
    const resolved = batchResult(await runIsolatedQuizImport(
      context('semantic'),{...options(approvedPair),roots:[approvedPair],decisionsFile:decisions},token));
    assert.equal(resolved.counts.skippedDuplicate,1);
    assert.equal(history('semantic',resolved.batchId).outcomes[0].reason,'confirmed_semantic_duplicate');
  });
  const { Client } = createRequire(path.join(config.importer.checkout,'package.json'))('pg');
  const realQuery = Client.prototype.query;
  const blockers = async (pid: number) => {
    for (let n=0;n<80;n++) {
      const {rows:waiting} = await monitor.query<{pid: number}>(
        'SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) AND datname=current_database()', [pid]);
      if (waiting.length) return waiting[0]!.pid;
      await delay(20);
    }
    throw Error('Expected a blocking PostgreSQL backend');
  };
  await t.test('two actual imports use independent sessions and revalidate after table-lock wait', async () => {
    const payload = scenario('Chú cuội trèo lên cây nào?', 'Serialized import');
    const file = source('parallel',[entry(payload,otherQuiz)]);
    await runQuizManagement(context('second'),{operation:'audit', target:'local-test', roots:[file]});
    let reached!: (pid:number)=>void, release!: ()=>void;
    const reachedLock = new Promise<number>(done=>{reached=done;});
    const held = new Promise<void>(done=>{release=done;});
    let first = true;
    Client.prototype.query = async function(sql: string,...args: unknown[]) {
      const result = await realQuery.call(this,sql,...args);
      if (first && sql === 'LOCK TABLE public.quiz_questions IN SHARE ROW EXCLUSIVE MODE') {
        first=false;
        reached(this.processID);
        await held;
      }
      return result;
    };
    try {
      const leader=run('first',file);
      const pid = await reachedLock;
      const follower=run('second',file);
      try {
        const waiting=await blockers(pid);
        assert.notEqual(pid,waiting);
        const lockRows=(await observer.query<{pid:number; mode:string; granted:boolean; relname:string}>(
          `SELECT l.pid,l.mode,l.granted,c.relname FROM pg_locks l JOIN pg_class c ON c.oid=l.relation
            WHERE l.pid=ANY($1::int[]) AND c.relname IN ('artist_quizzes','quiz_questions')`,[[pid,waiting]])).rows;
        assert(lockRows.some(l=>l.pid===waiting && l.relname==='artist_quizzes' && l.mode==='ShareLock' && l.granted));
        assert(lockRows.some(l=>l.pid===waiting && l.relname==='quiz_questions' && l.mode==='ShareRowExclusiveLock' && !l.granted));
        t.diagnostic(JSON.stringify({ independentPids:[pid,waiting],lockRows }));
      } finally { release(); }
      const [a,b] = await Promise.all([leader,follower]);
      assert.equal(a.counts.inserted,1);
      assert.equal(b.counts.inserted,0);
      assert.equal(b.counts.skippedDuplicate,1);
      const found=(await rows()).filter(row=>row.question_en===payload.question_en);
      assert.equal(found.length,1);
      assert.equal(found[0]?.quiz_id,otherQuiz);
    } finally { Client.prototype.query=realQuery; }
  });
  await t.test('ordinary outside writer contends during AG locks and can bypass dedupe after release', async () => {
    await beginQuizTransaction(external,true);
    const pid=(await external.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    const existingCopy=randomUUID();
    await observer.query('BEGIN');
    try {
      const outside=insertQuizQuestion(observer,existingCopy,quiz,existing);
      await blockers(pid);
      await external.query('COMMIT');
      await outside;
      const own=(await observer.query('SELECT 1 FROM public.quiz_questions WHERE id=$1',[existingCopy])).rows;
      assert.equal(own.length,1);
    } finally {
      await external.query('ROLLBACK');
      await observer.query('ROLLBACK');
    }
  });
  await t.test('an outside writer causes a bounded lock timeout and the stale retry rechecks', async () => {
    const payload=scenario('Ở đâu có chiếc gương nhỏ?', 'Outside writer first');
    const file=source('outside-first',[entry(payload)]);
    await external.query('BEGIN');
    try {
      await insertQuizQuestion(external,randomUUID(),quiz,payload);
      const waiting=await run('outside-first',file);
      assert.equal(history('outside-first',waiting.batchId).error,'55P03');
      await external.query('COMMIT');
    } finally { await external.query('ROLLBACK'); }
    const retried=await run('outside-first',file);
    assert.equal(retried.counts.inserted,0);
    assert.equal(retried.counts.skippedDuplicate,1);
  });
  for (const committed of [false,true]) {
    const mode=committed?'lost-ack':'interrupted';
    await t.test(mode+' reconciles a durable precommit journal exactly once',async()=>{
      const payload=scenario(committed ? 'Chiếc chìa khóa được tìm thấy lúc mấy giờ?'
        : 'Ngôi nhà nào nằm sát bờ hồ?',mode);
      const file=source(mode,[entry(payload)]);
      let wrote=false;
      Client.prototype.query=async function(sql:string,...args:unknown[]) {
        if (sql.startsWith('INSERT INTO public.quiz_questions')) wrote=true;
        if (sql==='COMMIT' && wrote) {
          if (committed) await realQuery.call(this,sql,...args);
          else await external.query('SELECT pg_terminate_backend($1)',[this.processID]);
          throw Object.assign(Error('synthetic transport break'),{code:'ECONNRESET'});
        }
        return realQuery.call(this,sql,...args);
      };
      try { await assert.rejects(run(mode,file),/QUIZ_BATCH_RECONCILIATION_REQUIRED/); }
      finally { Client.prototype.query=realQuery; }
      const [id] = fs.readdirSync(runState(mode));
      assert(id);
      assert.equal(history(mode,id,'precommit').outcomes[0].result,'inserted');
      assert.deepEqual(await pending(mode),[id]);
      assert.equal((await rows()).filter(row=>row.question_en===mode).length,committed?1:0);
      const retry=await run(mode,file);
      assert.equal(retry.counts.inserted,committed?0:1);
      assert.equal(history(mode,id).outcomes[0].verified,committed);
      const final=JSON.stringify(history(mode,id));
      assert.deepEqual(await pending(mode),[]);
      assert.equal((await run(mode,file)).counts.inserted,0);
      assert.equal(JSON.stringify(history(mode,id)),final);
      assert.equal((await rows()).filter(row=>row.question_en===mode).length,1);
      assert.deepEqual((await rows()).find(r=>r.id===existingId),initial);
    });
  }
});
