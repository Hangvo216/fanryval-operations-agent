export const CONTROL_CENTER_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Control Center · FanRyval</title>
<style>
  :root { color-scheme: dark; --page:#10151b; --panel:#171e27; --line:#303b49; --text:#eef3f9; --muted:#a9b7c9;
    --blue:#8ec7ff; --red:#ff969a; --amber:#f4cb7e; --green:#81dcb0; font: 15px/1.5 system-ui,sans-serif; }
  * { box-sizing:border-box; } [hidden] { display:none!important; } body { margin:0; background:var(--page); color:var(--text); }
  main { max-width:1380px; margin:auto; padding:44px 32px; } header,.toolbar,.actions,.dialog-head,.dialog-actions { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  header,.toolbar,.dialog-head { justify-content:space-between; } header { margin-bottom:24px; align-items:flex-end; }
  h1,h2,p { margin:0; } h1 { font-size:clamp(1.7rem,4vw,2.45rem); line-height:1.12; letter-spacing:-.032em; }
  h2 { font-size:1.25rem; } .brand { color:var(--blue); font-weight:650; margin-bottom:6px; } .muted,small { color:var(--muted); }
  button,select,.fields input { color:var(--text); background:var(--panel); border:1px solid var(--line); border-radius:6px; font:inherit; padding:7px 11px; }
  button { cursor:pointer; } button:disabled { opacity:.55; cursor:default; } a { color:var(--blue); text-underline-offset:3px; }
  button:hover:enabled,select:hover { border-color:var(--blue); } :focus-visible { outline:2px solid var(--blue); outline-offset:3px; }
  .primary { background:#a9d4ff; color:#101a27; border-color:#a9d4ff; font-weight:650; } label.inline { display:flex; gap:8px; align-items:center; }
  .stats { display:grid; grid-template-columns:repeat(6,1fr); gap:10px; margin:18px 0 24px; }
  .stat { padding:13px 15px; background:var(--panel); border:1px solid var(--line); border-radius:8px; }
  .stat span { display:block; font-size:1.65rem; font-weight:650; font-variant-numeric:tabular-nums; }
  .toolbar { margin-bottom:10px; } .table-wrap { overflow:auto; background:var(--panel); border:1px solid var(--line); border-radius:8px; }
  table { width:100%; text-align:left; border-collapse:collapse; } th,td { padding:14px 12px; vertical-align:top; }
  th { font-size:.8rem; color:var(--muted); background:#1c2631; white-space:nowrap; } td { border-top:1px solid var(--line); }
  td strong,td small { display:block; } td small { margin-top:4px; min-width:126px; }
  .nowrap { white-space:nowrap; font-variant-numeric:tabular-nums; } .actions { column-gap:9px; row-gap:5px; min-width:150px; }
  .action { background:none; color:var(--blue); border:0; padding:0; font-size:.9rem; text-decoration:underline; text-underline-offset:3px; }
  .action:disabled { color:var(--muted); text-decoration:none; } .badge { display:inline-block; border-radius:5px; padding:2px 8px; font-size:.82rem; font-weight:650; white-space:nowrap; background:#27313e; }
  .failed { color:var(--red); } .warning,.overdue { color:var(--amber); } .healthy { color:var(--green); } .running { color:var(--blue); }
  .badge.failed { background:#45282f; } .badge.warning,.badge.overdue { background:#413324; }
  .badge.healthy { background:#20392e; } .badge.running { background:#203a53; }
  .empty { padding:24px 12px; color:var(--muted); } .feedback { min-height:1.5em; margin:8px 0 14px; overflow-wrap:anywhere; }
  dialog { color:var(--text); background:var(--panel); border:1px solid var(--line); border-radius:10px; width:min(94vw,590px); max-height:88vh; padding:22px; }
  #detail { width:min(94vw,1040px); } dialog::backdrop { background:#070a10cc; } .dialog-head { margin-bottom:14px; }
  .fields { display:grid; grid-template-columns:1fr 1fr; gap:12px; } .fields label { display:grid; gap:6px; } .fields select { width:100%; }
  #quiz-source-row,#quiz-decisions-row,#fan-card-folder-row,#fan-card-batch-row { grid-column:1/-1; }
  .dialog-actions { margin-top:16px; } .launch-note { color:var(--muted); margin-top:12px; } #confirm-row { margin:12px 0; }
  .row-command { margin-top:8px; display:grid; gap:3px; justify-items:start; }
  .row-command code { font-size:.8rem; overflow-wrap:anywhere; }
  .row-command .action { font-size:.8rem; }
  .command { margin-top:14px; } .command .actions { justify-content:space-between; }
  .command input { width:100%; margin:6px 0; padding:9px; background:var(--page); color:var(--text); border:1px solid var(--line);
    border-radius:6px; font: 0.85rem/1.5 ui-monospace,monospace; }
  pre { white-space:pre-wrap; overflow-wrap:anywhere; background:var(--page); padding:16px; border-radius:6px; margin-bottom:0; }
  .quiz-review { border-top:1px solid var(--line); padding:16px 0; }
  .quiz-review-copy { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
  @media (max-width:600px) { .quiz-review-copy { grid-template-columns:1fr; } }
  @media (max-width:850px) { main { padding:25px 15px; } .stats { grid-template-columns:repeat(3,1fr); } }
  @media (max-width:400px) { .stats,.fields { grid-template-columns:repeat(2,1fr); } .stat { padding:8px; } }
</style>
</head>
<body>
<main>
  <header>
    <div><p class="brand">FanRyval Operations</p><h1>Agent Control Center</h1></div>
    <div class="actions">
      <label class="inline">Environment <select id="target"><option value="production">Production</option><option value="local">Local</option><option value="local-test">Local Test</option></select></label>
      <button id="refresh" type="button">Refresh</button>
    </div>
  </header>
  <div id="stats" class="stats" aria-label="Agent summary"></div>
  <div class="toolbar">
    <label class="inline">Show <select id="filter"><option value="all">All agents</option><option value="attention">Needs Attention</option><option value="healthy">Healthy</option><option value="running">Running</option></select></label>
    <span id="refreshed" class="muted" role="status">Loading agent status…</span>
  </div>
  <div class="table-wrap">
    <table><thead><tr><th scope="col">Agent</th><th scope="col">Health</th><th scope="col">Execution state</th><th scope="col">Last run (ET)</th><th scope="col">Duration</th><th scope="col">Latest result</th><th scope="col">Actions</th></tr></thead><tbody id="rows"></tbody></table>
  </div>
  <p id="notice" class="feedback" role="status"></p>
</main>
<dialog id="launch" aria-labelledby="launch-title">
  <form id="launch-form">
    <div class="dialog-head"><h2 id="launch-title">Launch agent</h2><button id="cancel-launch" type="button">Close</button></div>
    <div class="fields">
      <label>Target <select id="launch-target"></select></label>
      <label>Operation <select id="launch-action"></select></label>
      <label>Mode <select id="launch-mode"></select></label>
      <label id="workflow-row">Workflow <select id="workflow"><option value="all">All</option><option value="move-to-master">Move to Master</option><option value="move-to-skipped-new">Move to Skipped New</option></select></label>
      <label id="quiz-source-row" hidden>Source path <input id="quiz-source" type="text" maxlength="2048" autocomplete="off"></label>
      <label id="quiz-decisions-row" hidden>Review decisions file (optional) <input id="quiz-decisions" type="text" maxlength="2048" autocomplete="off"></label>
      <label id="fan-card-folder-row" hidden>YCI folder path <input id="fan-card-folder" type="text" maxlength="2048" autocomplete="off"></label>
      <label id="fan-card-batch-row" hidden><span id="fan-card-batch-label">Batch ID</span><input id="fan-card-batch" type="text" maxlength="36" autocomplete="off"></label>
    </div>
    <p id="launch-note" class="launch-note"></p>
    <div class="command">
      <div class="actions"><label for="run-command">CLI command</label><button id="copy-command" type="button" disabled>Copy command</button></div>
      <input id="run-command" type="text" readonly aria-describedby="command-help">
      <small id="command-help">Run from the agent checkout.</small>
      <small id="command-feedback" role="status"></small>
    </div>
    <div id="confirm-row" hidden><label><input type="checkbox" id="confirm"> Confirm live execution on Production</label></div>
    <div class="dialog-actions"><button class="primary" id="submit-launch" type="submit">Launch</button></div>
    <p id="launch-feedback" class="feedback" role="status"></p>
  </form>
</dialog>
<dialog id="detail" aria-labelledby="detail-title">
  <div class="dialog-head"><h2 id="detail-title">Run history</h2><button id="close-detail" type="button">Close</button></div>
  <div id="detail-content"></div>
</dialog>
<script>
const $ = id => document.getElementById(id);
const format = new Intl.DateTimeFormat('en-US', { timeZone:'America/New_York', year:'2-digit', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
const labels = { production:'Production', local:'Local', 'local-test':'Local Test', live:'Live', 'dry-run':'Dry run', test:'Test', fixture:'Fixture',
  failed:'Failed', warning:'Warning', overdue:'Overdue', healthy:'Healthy', unknown:'Unknown', running:'Running', 'not-running':'Not running',
  run:'Run now', resume:'Resume', retry:'Retry failed', watch:'Start watcher', stop:'Request graceful stop',
  audit:'Audit sources', prepare:'Prepare batch', import:'Import approved questions' };
let snapshot, refreshId = 0, detailId = 0, commandId = 0, selectedAgent;
function element(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function time(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  const parts = Object.fromEntries(format.formatToParts(new Date(value)).map(p => [p.type,p.value]));
  return parts.month + '/' + parts.day + '/' + parts.year + ' ' + parts.hour + ':' + parts.minute;
}
function duration(ms) {
  if (!Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.floor(ms / 1000));
  return [s >= 3600 ? Math.floor(s / 3600) + 'h' : '', s >= 60 ? Math.floor(s / 60) % 60 + 'm' : '', s % 60 + 's'].filter(Boolean).join(' ');
}
function action(text, onClick) {
  const button = element('button',text,'action');
  button.type = 'button'; button.disabled = !onClick;
  if (onClick) button.addEventListener('click',onClick);
  return button;
}
function badge(value) { return element('span',labels[value] || value,'badge ' + value); }
function tableRow(body, cells) {
  const row = element('tr');
  for (const value of cells) {
    const cell = element('td');
    cell.append(typeof value === 'string' ? document.createTextNode(value) : value);
    row.append(cell);
  }
  body.append(row);
}
function emptyRow(message) {
  const row = element('tr'); const cell = element('td',message,'empty'); cell.colSpan = 7; row.append(cell); $('rows').replaceChildren(row);
}
function rowCommand(command) {
  const block = element('div',null,'row-command');
  const code = element('code',command);
  const button = action('Copy command',async () => {
    try {
      await navigator.clipboard.writeText(command);
      button.textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = 'Selected for copying';
    }
  });
  block.append(element('small',snapshot.customConfig ? 'Local CLI command · add --config' : 'Local CLI command'),code,button);
  return block;
}
function render() {
  if (!snapshot) return;
  const { totals, agents, target } = snapshot;
  $('stats').replaceChildren(...[['total','Agents'],['failed','Failed'],['warning','Warning / overdue'],['unknown','Unknown'],['healthy','Healthy'],['running','Running']].map(([key,title]) => {
    const card = element('div',null,'stat'); card.append(element('div',title,'muted'),element('span',totals[key],key)); return card;
  }));
  const filter = $('filter').value;
  const rows = agents.filter(row => filter === 'all' || (filter === 'running' ? row.state === 'running' : filter === 'healthy' ? row.health === 'healthy' : row.health !== 'healthy'));
  $('rows').replaceChildren();
  if (!rows.length) emptyRow('No agents match this filter.');
  for (const row of rows) {
    const name = element('div'); name.append(element('strong',row.name));
    if (!row.supported) name.append(element('small','Unsupported on ' + labels[target]));
    if (row.agent === 'qa') name.append(element('small','Local workspace · choose a provider in the CLI'));
    if (snapshot.localCommands?.[row.agent]) name.append(rowCommand(snapshot.localCommands[row.agent]));
    const health = element('div'); health.append(badge(row.health));
    if (row.overdue) health.append(element('small','Missed ' + time(row.overdue) + ' ET','warning'));
    const running = element('div'); running.append(row.watcher && row.state === 'not-running' ? element('span','Watcher idle','badge running') : badge(row.state));
    if (row.current) {
      const start = row.current.startedAt;
      running.append(element('small',(row.current.mode ? labels[row.current.mode] + ' · ' : '') + (start ? time(start) + ' ET · ' + duration(Date.now() - Date.parse(start)) : 'Start time unavailable')));
      if (row.current.stage) running.append(element('small',row.current.stage));
    }
    if (row.executionIssue) running.append(element('small',row.executionIssue));
    const latest = row.latest;
    const result = element('div',row.issue || latest?.summary || (row.agent === 'quiz' ? 'No quiz runs recorded' : 'No live run recorded'));
    if (row.pendingRecovery) result.append(element('small','Recovery pending','warning'));
    const actions = element('div',null,'actions');
    actions.append(action('Report',latest && (() => showArtifact(row,target,latest,'report'))),
      action('Error log',latest && (() => showArtifact(row,target,latest,'errors'))),
      action('History',row.supported && (() => showHistory(row,target,['quiz','fanCard'].includes(row.agent) ? row.latest?.mode ?? 'dry-run' : 'live'))),
      action('Launch',row.agent === 'qa' ? null : () => showLaunch(row)));
    if (row.agent === 'quiz' && latest?.details?.reviewBatch) actions.append(action('Review batch',() => showQuizReview(row,target,latest)));
    if (row.agent === 'weekly') {
      const details = element('a','Details'); details.href = '/weekly-sync?target=' + encodeURIComponent(target); actions.append(details);
    }
    if (row.agent === 'fanCard' && snapshot.fanCardReviewUrl) {
      const review = element('a','Review in MH'); review.href = snapshot.fanCardReviewUrl;
      review.target = '_blank'; review.rel = 'noopener noreferrer'; actions.append(review);
    }
    if (row.agent === 'marketing' || row.agent === 'skippedNewAutoReview') {
      actions.append(action('Check status',() => showAgentStatus(row)));
    }
    tableRow($('rows'),[name,health,running,element('time',time(latest?.startedAt),'nowrap'),element('span',duration(latest?.durationMs),'nowrap'),result,actions]);
  }
}
async function load() {
  const id = ++refreshId, target = $('target').value;
  $('refreshed').textContent = 'Refreshing ' + labels[target] + '…';
  try {
    const response = await fetch('/api/control-center?target=' + encodeURIComponent(target), { cache:'no-store', signal:AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error();
    const next = await response.json();
    if (id !== refreshId) return;
    snapshot = next; render(); $('refreshed').textContent = 'Last refreshed ' + time(snapshot.refreshedAt) + ' ET';
  } catch {
    if (id !== refreshId) return;
    $('refreshed').textContent = snapshot ? 'Refresh failed · stale as of ' + time(snapshot.refreshedAt) + ' ET' : 'Refresh failed · no data available';
    if (!snapshot) emptyRow('Agent status is unavailable.');
  }
}
function detail(title) {
  $('detail-title').textContent = title;
  $('detail-content').replaceChildren(element('p','Loading…','muted'));
  if (!$('detail').open) $('detail').showModal();
  return ++detailId;
}
function artifactUrl(row,target,run,format) {
  return '/api/control-center/artifact?' + new URLSearchParams({ agent:row.agent,target, id:run.runId,mode:run.mode,format });
}
function quizReviewText(payload) {
  const index = payload.correct_option;
  return [payload.question_vi || '(Missing question)',
    ...(Array.isArray(payload.options_vi) ? payload.options_vi.map((choice,i) => String.fromCharCode(65 + i) + '. ' + (choice ?? '')) : []),
    'Correct choice: ' + (Number.isInteger(index) && index >= 0 && index < 4 ? String.fromCharCode(65 + index) : 'Missing'),
    'Difficulty: ' + (payload.level || 'Missing'), payload.explanation_vi].filter(Boolean).join('\n');
}
function quizReviewCard(item, selected, updateSelection) {
  const card = element('section',null,'quiz-review');
  card.append(element('strong',item.artist + ' · ' + (item.source.number ? 'Q' + item.source.number : item.source.location)));
  card.append(element('p',item.source.file + ' · ' + ({ ready:'Ready for approval', review:'Needs review', excluded:'Excluded duplicate' })[item.disposition],'muted'));
  const comparison = element('div',null,'quiz-review-copy');
  for (const [label,payload] of [['Original',item.edit.original],[item.edit.changed ? 'Suggested copy edit' : 'Draft',item.edit.suggested]]) {
    const column = element('div');
    column.append(element('strong',label),element('pre',quizReviewText(payload)));
    comparison.append(column);
  }
  card.append(comparison);
  for (const note of item.notes) card.append(element('p',note,'warning'));
  for (const {reason,question} of item.matches) {
    const entry = element('details');
    const location = question.productionId ? 'Database question ' + question.productionId
      : [question.source?.file,question.source?.number ? 'Q' + question.source.number : question.source?.location].filter(Boolean).join(' · ');
    entry.append(element('summary',reason.replaceAll('_',' ') + ' · ' + location),element('pre',quizReviewText(question.payload)));
    if (item.artistId) entry.append(element('pre','Artist ID: ' + item.artistId + '\nFingerprints: ' + item.fingerprint + '\n' + question.fingerprint));
    card.append(entry);
  }
  if (item.disposition === 'ready') {
    const label = element('label',null,'inline');
    const checkbox = element('input'); checkbox.type = 'checkbox'; checkbox.checked = selected.has(item.index);
    checkbox.onchange = () => {
      if (checkbox.checked) selected.add(item.index);
      else selected.delete(item.index);
      updateSelection();
    };
    label.append(checkbox,document.createTextNode('Approve this version')); card.append(label);
  }
  return card;
}
async function showQuizReview(row,target,run,back) {
  const id = detail('Quiz Agent · Review batch');
  try {
    const response = await fetch(artifactUrl(row,target,run,'review'));
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (id !== detailId) return;
    const chosen = new Set();
    const tools = element('div',null,'actions');
    if (back) tools.append(action('Back to history',back));
    const draft = element('a','Download editable draft');
    draft.href = artifactUrl(row,target,run,'draft'); draft.download = 'quiz-batch-draft.json';
    const approved = action('Download approved questions',() => {
      const questions = data.questions.filter(item => item.disposition === 'ready' && chosen.has(item.index))
        .map(item => ({ ...item.draft, approved:true }));
      if (!questions.length) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify({ questions },null,2)],{ type:'application/json' }));
      const link = element('a'); link.href = url; link.download = 'quiz-batch-approved.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(url),1000);
    });
    const selectionCount = element('span','');
    const filter = element('select'); filter.setAttribute('aria-label','Review filter');
    for (const [value,label] of [['all','All questions'],['ready','Ready for approval'],['review','Needs review'],['excluded','Excluded duplicates']]) {
      const option = element('option',label); option.value = value; filter.append(option);
    }
    const rows = element('div');
    const pages = element('div',null,'actions');
    const updateSelection = () => {
      approved.disabled = chosen.size === 0;
      selectionCount.textContent = chosen.size + ' selected';
    };
    let page = 0;
    const renderPage = () => {
      const filtered = data.questions.filter(item => filter.value === 'all' || item.disposition === filter.value);
      rows.replaceChildren(...filtered.slice(page * 20,(page + 1) * 20).map(item => quizReviewCard(item,chosen,updateSelection)));
      if (!rows.children.length) rows.append(element('p','No questions in this view.','muted'));
      pages.replaceChildren();
      if (page > 0) pages.append(action('Previous page',() => { page--; renderPage(); }));
      if ((page + 1) * 20 < filtered.length) pages.append(action('Next page',() => { page++; renderPage(); }));
    };
    tools.append(draft,approved,selectionCount,filter);
    filter.onchange = () => { page = 0; renderPage(); };
    const summary = element('p',data.counts.ready + ' ready · ' + data.counts.needsReview + ' need review · ' + data.counts.excluded + ' excluded','launch-note');
    const guidance = element('p','Approve reviewed versions here. Resolve copy and content flags in the draft, or supply reviewed duplicate decisions and prepare again. Import the approved JSON separately.','muted');
    $('detail-content').replaceChildren(summary,guidance,tools,rows,pages);
    for (const issue of data.sourceIssues) summary.append(element('small',issue.file + ': ' + issue.issues.join(', '),'warning'));
    updateSelection(); renderPage();
  } catch {
    if (id === detailId) $('detail-content').replaceChildren(element('p','Quiz review unavailable. Refresh and try again.','warning'));
  }
}
async function showAgentStatus(row) {
  const id = detail(row.name + ' · Status');
  const endpoint = row.agent === 'marketing' ? '/api/control-center/marketing-status' : '/api/control-center/skipped-new-auto-review-status';
  try {
    const response = await fetch(endpoint, { cache:'no-store' });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (id !== detailId) return;
    let summary = '';
    if (row.agent === 'marketing') {
      const s = data.status || {};
      summary = [
        'State: ' + (s.state || 'unknown'),
        'Worker lock: ' + (data.lockPresent ? 'present' : 'absent'),
        'Stop requested: ' + (data.stopRequested ? 'yes' : 'no'),
        s.lastHeartbeat ? 'Last heartbeat: ' + time(s.lastHeartbeat) + ' ET' : null,
        s.lastSuccess ? 'Last success: ' + time(s.lastSuccess) + ' ET' : null,
      ].filter(Boolean).join(' · ');
    } else {
      const r = data.lastRun || {};
      summary = [
        'Status: ' + (data.status || 'unknown'),
        data.policyVersion ? 'Policy: ' + data.policyVersion : null,
        r.target ? 'Target: ' + (labels[r.target] || r.target) : null,
        r.counts ? 'Processed: ' + r.counts.processed + ' / ' + r.counts.fetched : null,
        r.counts ? 'Deleted: ' + r.counts.deleted : null,
      ].filter(Boolean).join(' · ');
    }
    $('detail-content').replaceChildren(element('p',summary,'launch-note'),element('pre',JSON.stringify(data,null,2)));
  } catch { if (id === detailId) $('detail-content').replaceChildren(element('p',row.name + ' status unavailable. Refresh and try again.','warning')); }
}
async function showArtifact(row,target,run,format,back) {
  const id = detail(row.name + ' · ' + (format === 'errors' ? 'Error log' : 'Report'));
  try {
    const response = await fetch(artifactUrl(row,target,run,format));
    if (!response.ok) throw new Error();
    const text = await response.text();
    if (id !== detailId) return;
    const tools = element('div',null,'actions');
    if (back) tools.append(action('Back to history',back));
    const json = element('a','JSON'); json.href = artifactUrl(row,target,run,'json'); json.target = '_blank'; json.rel = 'noopener'; tools.append(json);
    $('detail-content').replaceChildren(tools,element('p',labels[target] + ' · ' + labels[run.mode] + ' · ' + time(run.startedAt) + ' ET','launch-note'),element('pre',text));
  } catch { if (id === detailId) $('detail-content').replaceChildren(element('p','Artifact unavailable. Refresh and try again.','warning')); }
}
function options(select, values) {
  select.replaceChildren(...values.map(value => { const node = element('option',labels[value] || value); node.value = value; return node; }));
}
function disabledOption(select, label) {
  const node = element('option',label); node.disabled = true; select.append(node);
}
async function showHistory(row,target,mode,offset = 0) {
  const id = detail(row.name + ' · ' + labels[target] + ' history');
  try {
    const response = await fetch('/api/control-center/history?' + new URLSearchParams({ agent:row.agent,target,mode,offset }));
    if (!response.ok) throw new Error();
    const { runs, hasMore } = await response.json();
    if (id !== detailId) return;
    const picker = element('select'); options(picker,['quiz','fanCard'].includes(row.agent) ? ['live','dry-run'] : ['live','dry-run','test','fixture']); picker.value = mode;
    picker.onchange = () => showHistory(row,target,picker.value);
    const pickerLabel = element('label','Execution mode ','inline'); pickerLabel.append(picker);
    $('detail-content').replaceChildren(pickerLabel);
    if (!runs.length) { $('detail-content').append(element('p','No runs recorded for this mode.','empty')); return; }
    const wrap = element('div',null,'table-wrap'); const table = element('table'); const header = element('tr');
    for (const label of ['Started (ET)','Target','Mode','Outcome','Duration','Result','Artifacts']) header.append(element('th',label));
    const head = element('thead'); head.append(header); const body = element('tbody'); table.append(head,body); wrap.append(table);
    wrap.style.marginTop = '12px'; $('detail-content').append(wrap);
    for (const run of runs) {
      const links = element('div',null,'actions'); const back = () => showHistory(row,target,mode,offset);
      links.append(action('Report',() => showArtifact(row,target,run,'report',back)),action('Error log',() => showArtifact(row,target,run,'errors',back)));
      if (row.agent === 'quiz' && run.details?.reviewBatch) links.append(action('Review batch',() => showQuizReview(row,target,run,back)));
      tableRow(body,[element('time',time(run.startedAt),'nowrap'),labels[run.target],labels[run.mode],run.kind === 'watcher' ? 'Watcher · ' + run.status : run.status,duration(run.durationMs),run.summary,links]);
    }
    const pages = element('div',null,'dialog-actions');
    if (offset) pages.append(action('Previous page',() => showHistory(row,target,mode,offset - 50)));
    if (hasMore) pages.append(action('Next page',() => showHistory(row,target,mode,offset + 50)));
    $('detail-content').append(pages);
  } catch { if (id === detailId) $('detail-content').replaceChildren(element('p','History unavailable. Refresh and try again.','warning')); }
}
function launchSelection() {
  const selection = { agent:selectedAgent.agent,target:$('launch-target').value,action:$('launch-action').value,mode:$('launch-mode').value };
  if (selection.agent === 'movement') selection.workflow = $('workflow').value;
  if (selection.agent === 'quiz') {
    const source = $('quiz-source').value.trim();
    const decisions = $('quiz-decisions').value.trim();
    if (source) selection.source = source;
    if (decisions) selection.decisions = decisions;
  }
  if (selection.agent === 'fanCard') {
    const folder = $('fan-card-folder').value.trim();
    const batchId = $('fan-card-batch').value.trim();
    if (folder && selection.action === 'upload') selection.folder = folder;
    if (batchId) selection.batchId = batchId;
  }
  return selection;
}
async function updateCommand() {
  const id = ++commandId;
  const input = $('run-command');
  const copy = $('copy-command');
  input.value = ''; input.placeholder = 'Loading command…'; copy.disabled = true;
  $('command-help').textContent = 'Run from the agent checkout.';
  $('command-feedback').textContent = '';
  try {
    const response = await fetch('/api/control-center/command?' + new URLSearchParams(launchSelection()));
    if (!response.ok) {
      const { code } = await response.json();
      throw new Error(code === 'QUIZ_IMPORT_SOURCE_REQUIRED' ? 'Enter an approved source path'
        : code === 'QUIZ_PREPARE_SOURCE_REQUIRED' ? 'Enter a source path'
        : code === 'FAN_CARD_FOLDER_REQUIRED' ? 'Enter a YCI folder path'
          : code === 'FAN_CARD_BATCH_REQUIRED' ? 'Enter the batch UUID' : 'Command unavailable');
    }
    const { command, customConfig } = await response.json();
    if (id !== commandId) return;
    input.value = command;
    copy.disabled = false;
    if (customConfig) $('command-help').textContent = 'Run from the agent checkout and append --config with the dashboard’s config file.';
  } catch (error) {
    if (id === commandId) input.placeholder = error.message;
  }
}
function launchFields() {
  const choices = snapshot.launchOptions[selectedAgent.agent]; const action = $('launch-action').value;
  const selectedMode = $('launch-mode').value;
  const isQuiz = selectedAgent.agent === 'quiz';
  const isFanCard = selectedAgent.agent === 'fanCard';
  if (isQuiz) {
    const selectedTarget = $('launch-target').value;
    options($('launch-target'),action === 'import' ? ['production'] : ['local','local-test','production']);
    if ([...$('launch-target').options].some(opt => opt.value === selectedTarget)) $('launch-target').value = selectedTarget;
    $('quiz-source').required = action !== 'audit';
    $('launch-note').textContent = action === 'import'
      ? 'Enter an approved source file. Each artist needs an existing production quiz.'
      : action === 'prepare' ? 'Compare a source file or folder with captured sources and the selected database, then review the local draft.'
        : 'Audit is read-only in the database. Leave the source blank to recheck previously captured sources.';
  }
  if (isFanCard) {
    $('fan-card-folder-row').hidden = action !== 'upload';
    $('fan-card-folder').required = action === 'upload';
    $('fan-card-batch-label').textContent = action === 'upload' ? 'Batch ID (for resume)' : 'Batch ID';
    $('fan-card-batch').required = action !== 'upload';
    $('launch-note').textContent = action === 'upload' ? 'Select a folder under the configured YCI workspace.'
      : action === 'status' ? 'The report shows the counts returned by MH.'
        : 'This requires a fully reviewed batch and syncs Keep files to the configured local MH destination.';
  }
  options($('launch-mode'),action === 'run' || action === 'upload' ? choices.modes : [['audit','prepare','status'].includes(action) ? 'dry-run' : 'live']);
  if ([...$('launch-mode').options].some(opt => opt.value === selectedMode)) $('launch-mode').value = selectedMode;
  if (selectedAgent.agent === 'marketing' && action === 'run') disabledOption($('launch-mode'),'Dry run (pending verification)');
  const confirm = $('launch-target').value === 'production' && $('launch-mode').value === 'live';
  $('confirm-row').hidden = !confirm; $('confirm').checked = false; $('confirm').required = confirm;
  $('submit-launch').textContent = action === 'stop' ? 'Request stop'
    : action === 'audit' ? 'Run audit' : action === 'prepare' ? 'Prepare batch' : action === 'import' ? 'Import questions'
      : action === 'upload' ? ($('launch-mode').value === 'dry-run' ? 'Preview upload' : 'Upload for Review')
        : action === 'status' ? 'Review Progress' : action === 'finalize' ? 'Finalize & Sync' : 'Launch';
  void updateCommand();
}
function showLaunch(row) {
  selectedAgent = row;
  $('launch-title').textContent = 'Launch ' + row.name;
  const config = snapshot.launchOptions[row.agent];
  options($('launch-target'),row.agent === 'marketing' ? ['local'] : ['local','local-test','production']);
  if (row.agent === 'quiz') $('launch-target').value = snapshot.target;
  if (row.agent === 'marketing') disabledOption($('launch-target'),'Production (unverified)');
  options($('launch-action'),config.actions); options($('launch-mode'),config.modes); $('launch-mode').value = config.defaultMode;
  if (row.agent === 'fanCard') {
    $('launch-target').value = snapshot.target || 'local-test';
    const names = {upload:'Upload for Review',status:'Review Progress',finalize:'Finalize & Sync'};
    for (const option of $('launch-action').options) option.textContent = names[option.value];
  }
  $('workflow-row').hidden = row.agent !== 'movement'; $('workflow').value = 'all'; $('launch-feedback').textContent = '';
  $('quiz-source-row').hidden = $('quiz-decisions-row').hidden = row.agent !== 'quiz';
  $('quiz-source').required = false; $('quiz-source').value = ''; $('quiz-decisions').value = '';
  $('fan-card-folder-row').hidden = $('fan-card-batch-row').hidden = row.agent !== 'fanCard';
  $('fan-card-folder').required = $('fan-card-batch').required = false;
  $('fan-card-folder').value = $('fan-card-batch').value = '';
  $('launch-note').textContent = row.agent === 'marketing' ? 'Production targeting is unverified. Dashboard preview is pending verification. Live runs use the configured local gateway and scoped worker credential.'
    : row.agent === 'pulse' ? 'Live runs automatically reconcile pending files and archive moves.'
      : row.agent === 'skippedNewAutoReview' ? 'Reviews pending skipped-new tracks using the centralized policy.'
        : row.agent === 'weekly' ? 'File-selected test runs are available in the CLI.' : '';
  launchFields(); $('launch').showModal();
}
$('launch-form').onsubmit = async event => {
  event.preventDefault();
  const input = { ...launchSelection(), confirmProduction:$('confirm').checked };
  $('submit-launch').disabled = true;
  $('launch-feedback').textContent = 'Checking prerequisites…';
  try {
    const response = await fetch('/api/control-center/launch',{ method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input) });
    const result = await response.json();
    if (!response.ok || !result.started) throw new Error(result.message || result.code || 'Launch failed');
    $('notice').textContent = labels[input.target] + ' · ' + selectedAgent.name + ' · ' + (input.action === 'stop' ? 'Graceful stop requested' : 'Process started · run ' + result.runId);
    $('notice').className = 'feedback running'; $('launch').close();
  } catch (error) { $('launch-feedback').textContent = error.message; $('launch-feedback').className = 'feedback warning'; }
  finally { $('submit-launch').disabled = false; void load(); }
};
for (const id of ['launch-action','launch-target','launch-mode']) $(id).onchange = launchFields;
$('workflow').onchange = updateCommand;
$('quiz-source').onchange = $('quiz-decisions').onchange = updateCommand;
$('fan-card-folder').onchange = $('fan-card-batch').onchange = updateCommand;
$('copy-command').onclick = async () => {
  const input = $('run-command');
  const id = commandId;
  try {
    await navigator.clipboard.writeText(input.value);
    if (id === commandId) $('command-feedback').textContent = 'Copied.';
  } catch {
    if (id !== commandId) return;
    input.focus(); input.select();
    $('command-feedback').textContent = 'Command selected. Use your clipboard shortcut to copy.';
  }
};
$('cancel-launch').onclick = () => $('launch').close();
$('close-detail').onclick = () => { detailId++; $('detail').close(); };
$('target').onchange = () => { snapshot = undefined; $('stats').replaceChildren(); $('notice').textContent = ''; emptyRow('Loading agent status…'); void load(); };
$('filter').onchange = render; $('refresh').onclick = load;
emptyRow('Loading agent status…'); void load(); setInterval(load, 300000);
</script>
</body></html>`;
