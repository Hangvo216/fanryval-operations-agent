import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { AgentConfig } from './config.ts';
import { AgentError, errorCode, projectRoot, requireValue } from './config.ts';
import type { Mode, Target } from './checkpoint.ts';
import type { DashboardFilter } from './dashboard-data.ts';
import { buildControlCenterSnapshot, buildDashboardSnapshot } from './dashboard-data.ts';
import { CONTROL_CENTER_HTML } from './control-center-page.ts';
import { agentHistory, findReport, supportsTarget } from './control-center-data.ts';
import { launchAgent, launchCommand, launchOptions } from './control-center-launch.ts';
import { marketingStatus } from './marketing-agent.ts';
import { getSkippedNewAutoReviewStatus } from './skipped-new-auto-review-agent.ts';
import { agents, modes, reportErrors, reportMarkdown, safeId, safeRuntimePath, targets } from './run-report.ts';
import { quizPreparationPath } from './quiz-preparation.ts';
import type { AgentId, RunMode } from './run-report.ts';

export interface DashboardServerOptions {
  port?: number;
  host?: string;
  root?: string;
  configFile?: string;
}

export interface RunningDashboardServer {
  server: http.Server;
  url: string;
  port: number;
  close: () => Promise<void>;
}

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Weekly Sync Agent Dashboard</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0d1117;
      --panel: #161b22;
      --panel-alt: #1c222b;
      --border: #30363d;
      --text: #e6edf3;
      --muted: #8b949e;
      --pass: #2ea043;
      --pass-bg: rgba(46, 160, 67, 0.16);
      --failed: #d29922;
      --failed-bg: rgba(210, 153, 34, 0.16);
      --error: #f85149;
      --error-bg: rgba(248, 81, 73, 0.16);
      --accent: #58a6ff;
      --pending: #8b949e;
      --pending-bg: rgba(139, 148, 158, 0.16);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .container {
      max-width: 1240px;
      margin: 0 auto;
      padding: 24px 20px 48px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      margin-bottom: 24px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
    }
    h1 {
      margin: 0;
      font-size: 1.4rem;
      font-weight: 650;
      letter-spacing: -0.01em;
    }
    .subtitle {
      margin: 4px 0 0;
      color: var(--muted);
      font-size: 0.875rem;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    label {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 0.75rem;
      color: var(--muted);
    }
    select, button {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 7px 10px;
      font-size: 0.85rem;
      cursor: pointer;
    }
    button:hover, select:hover {
      border-color: var(--accent);
    }
    a { color:var(--accent); }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 12px;
      margin-bottom: 24px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .card-label {
      font-size: 0.78rem;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .card-value {
      margin-top: 6px;
      font-size: 1.65rem;
      font-weight: 700;
    }
    .card-sub {
      margin-top: 2px;
      font-size: 0.8rem;
      color: var(--muted);
    }
    .card.pass .card-value { color: var(--pass); }
    .card.failed .card-value { color: var(--failed); }
    .card.error .card-value { color: var(--error); }
    .section {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
      margin-bottom: 20px;
    }
    .section-header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 14px;
    }
    .section-title {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.875rem;
    }
    th, td {
      text-align: left;
      padding: 10px 8px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    th {
      color: var(--muted);
      font-weight: 600;
      font-size: 0.78rem;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    tr.week-row { cursor: pointer; }
    tr.week-row:hover { background: var(--panel-alt); }
    tr.week-row.selected { background: rgba(88, 166, 255, 0.12); }
    .bar-track {
      display: flex;
      width: 160px;
      height: 10px;
      background: var(--panel-alt);
      border-radius: 999px;
      overflow: hidden;
    }
    .bar-pass { background: var(--pass); }
    .bar-failed { background: var(--failed); }
    .bar-error { background: var(--error); }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.74rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .badge.pass { color: var(--pass); background: var(--pass-bg); }
    .badge.failed { color: var(--failed); background: var(--failed-bg); }
    .badge.error { color: var(--error); background: var(--error-bg); }
    .badge.pending { color: var(--pending); background: var(--pending-bg); }
    .pill-list {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 14px;
    }
    .pill {
      background: var(--panel-alt);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 0.8rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    .cp-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 10px;
      margin-bottom: 16px;
    }
    .batch-group {
      border-top: 1px solid var(--border);
      padding-top: 16px;
      margin-top: 16px;
    }
    .batch-title {
      margin: 0 0 4px;
      font-size: 1rem;
    }
    .batch-numbers {
      max-width: 360px;
      line-height: 1.5;
    }
    .cp-card {
      background: var(--panel-alt);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 0.8rem;
    }
    .cp-card.dimmed {
      opacity: 0.45;
      filter: brightness(0.7);
    }
    .checkpoint-filters {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin: 14px 0;
    }
    .checkpoint-filters button[aria-pressed="true"] {
      border-color: var(--accent);
      background: rgba(88, 166, 255, 0.18);
    }
    .cp-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
      margin-bottom: 4px;
      font-weight: 600;
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.8rem;
    }
    .empty {
      color: var(--muted);
      padding: 24px 0;
      text-align: center;
      font-size: 0.9rem;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <a href="/">Agent Control Center</a>
        <h1>Weekly Sync Agent Dashboard</h1>
        <p class="subtitle" id="generated-at">Loading weekly batch checkpoints...</p>
      </div>
      <div class="controls">
        <label>
          Mode
          <select id="filter-mode">
            <option value="all">All</option>
            <option value="normal">Normal</option>
            <option value="test">Test</option>
          </select>
        </label>
        <label>
          Target
          <select id="filter-target">
            <option value="all">All</option>
            <option value="production">Production</option>
            <option value="local">Local</option>
            <option value="local-test">Local-Test</option>
          </select>
        </label>
        <label>
          Week
          <select id="filter-week">
            <option value="">All Weeks</option>
          </select>
        </label>
        <button id="refresh-btn" type="button">Refresh</button>
      </div>
    </header>

    <section class="kpis" id="kpis"></section>

    <section class="section">
      <div class="section-header">
        <h2 class="section-title">Batches by Week</h2>
        <span class="subtitle" id="week-count-label"></span>
      </div>
      <div id="weeks-container"></div>
    </section>

    <section class="section" id="drilldown-section">
      <div class="section-header">
        <h2 class="section-title" id="drilldown-title">Week Details</h2>
        <span class="subtitle" id="drilldown-subtitle"></span>
      </div>
      <div id="drilldown-container"></div>
    </section>
  </div>

  <script>
    const state = {
      snapshot: null,
      selectedWeek: null,
      checkpointFilters: {},
    };

    const modeSelect = document.getElementById('filter-mode');
    const targetSelect = document.getElementById('filter-target');
    const weekSelect = document.getElementById('filter-week');
    const refreshBtn = document.getElementById('refresh-btn');

    function el(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function formatDuration(ms) {
      if (typeof ms !== 'number') return '—';
      if (ms < 1000) return ms + 'ms';
      const sec = Math.round(ms / 100) / 10;
      if (sec < 60) return sec + 's';
      const mins = Math.floor(sec / 60);
      const rem = Math.round(sec % 60);
      return mins + 'm ' + rem + 's';
    }

    function formatTime(iso) {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '—';
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'2-digit',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
        .formatToParts(d).map(part => [part.type,part.value]));
      return p.month + '/' + p.day + '/' + p.year + ' ' + p.hour + ':' + p.minute + ' ET';
    }

    function checkpointCounts(scopes) {
      const counts = { batches: 0, completed: 0, failed: 0, inProgress: 0, pending: 0, skipped: 0 };
      for (const scope of scopes) {
        if (!scope.batch) continue;
        counts.batches++;
        for (const cp of scope.checkpoints) {
          if (cp.status === 'completed') counts.completed++;
          else if (cp.status === 'failed') counts.failed++;
          else if (cp.status === 'in_progress') counts.inProgress++;
          else if (cp.status === 'skipped') counts.skipped++;
          else counts.pending++;
        }
      }
      return counts;
    }

    function batchNumbers(scopes) {
      return [...new Set(scopes.map(scope => scope.batch).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }

    function checkpointGroup(cp) {
      if (cp.outcome === 'pass') return 'pass';
      if (cp.outcome === 'failed' || cp.outcome === 'error') return 'failed';
      return 'other';
    }

    function renderKpis(weeks) {
      const container = document.getElementById('kpis');
      container.replaceChildren();
      const counts = checkpointCounts(weeks.flatMap(week => week.checkpoints));
      const items = [
        { label: 'Weeks', value: weeks.length, sub: 'With recorded activity', cls: '' },
        { label: 'Batch checkpoint sets', value: counts.batches, sub: 'Across visible weeks', cls: '' },
        { label: 'Completed', value: counts.completed, sub: 'Checkpoints', cls: 'pass' },
        { label: 'Failed', value: counts.failed, sub: 'Checkpoints', cls: 'failed' },
        { label: 'In progress', value: counts.inProgress, sub: 'Checkpoints', cls: '' },
        { label: 'Pending', value: counts.pending, sub: 'Checkpoints', cls: '' },
      ];

      for (const item of items) {
        const card = el('div', ('card ' + item.cls).trim());
        card.appendChild(el('div', 'card-label', item.label));
        card.appendChild(el('div', 'card-value', item.value));
        card.appendChild(el('div', 'card-sub', item.sub));
        container.appendChild(card);
      }
    }

    function renderWeekOptions(availableWeeks, activeWeek) {
      const current = activeWeek || '';
      weekSelect.replaceChildren();
      const allOpt = el('option', '', 'All Weeks');
      allOpt.value = '';
      weekSelect.appendChild(allOpt);
      for (const w of availableWeeks) {
        const opt = el('option', '', w);
        opt.value = w;
        if (w === current) opt.selected = true;
        weekSelect.appendChild(opt);
      }
    }

    function renderWeeksTable(weeks) {
      const container = document.getElementById('weeks-container');
      const label = document.getElementById('week-count-label');
      label.textContent = weeks.length + ' week(s)';
      container.replaceChildren();

      if (weeks.length === 0) {
        container.appendChild(el('div', 'empty', 'No weeks found for the selected filters.'));
        return;
      }

      if (!state.selectedWeek || !weeks.some(w => w.week === state.selectedWeek)) {
        state.selectedWeek = weeks[0].week;
      }

      const table = el('table');
      const thead = el('thead');
      const headRow = el('tr');
      for (const h of ['Week', 'Batch numbers', 'Checkpoint sets', 'Completed', 'Failed', 'In progress', 'Pending', 'Skipped']) {
        headRow.appendChild(el('th', '', h));
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = el('tbody');
      for (const w of weeks) {
        const tr = el('tr', 'week-row' + (w.week === state.selectedWeek ? ' selected' : ''));
        tr.addEventListener('click', () => {
          state.selectedWeek = w.week;
          renderWeeksTable(weeks);
          renderDrilldown(weeks);
        });

        tr.appendChild(el('td', 'mono', w.week));
        tr.appendChild(el('td', 'mono batch-numbers', batchNumbers(w.checkpoints).join(', ') || '—'));
        const counts = checkpointCounts(w.checkpoints);
        for (const key of ['batches', 'completed', 'failed', 'inProgress', 'pending', 'skipped']) {
          tr.appendChild(el('td', '', counts[key]));
        }
        tbody.appendChild(tr);
      }

      table.appendChild(tbody);
      container.appendChild(table);
    }

    function renderDrilldown(weeks) {
      const title = document.getElementById('drilldown-title');
      const subtitle = document.getElementById('drilldown-subtitle');
      const container = document.getElementById('drilldown-container');
      container.replaceChildren();

      const week = weeks.find(w => w.week === state.selectedWeek);
      if (!week) {
        title.textContent = 'Week Details';
        subtitle.textContent = '';
        container.appendChild(el('div', 'empty', 'Select a week above to inspect its batches and checkpoints.'));
        return;
      }

      title.textContent = 'Week Details: ' + week.week;
      const counts = checkpointCounts(week.checkpoints);
      subtitle.textContent = batchNumbers(week.checkpoints).length + ' batch number(s) · ' + counts.batches + ' checkpoint set(s)';

      const batchScopes = week.checkpoints.filter(scope => scope.batch);
      const selectedFilter = state.checkpointFilters[week.week] || 'all';
      if (batchScopes.length > 0) {
        const groups = batchScopes.flatMap(scope => scope.checkpoints).map(checkpointGroup);
        const filters = el('div', 'checkpoint-filters');
        filters.appendChild(el('span', 'subtitle', 'Highlight checkpoints:'));
        for (const [value, label] of [['all', 'All'], ['pass', 'Pass'], ['failed', 'Failed'], ['other', 'Other']]) {
          const count = value === 'all' ? groups.length : groups.filter(group => group === value).length;
          const button = el('button', '', label + ' (' + count + ')');
          button.type = 'button';
          button.setAttribute('aria-pressed', String(selectedFilter === value));
          button.addEventListener('click', () => {
            state.checkpointFilters[week.week] = value;
            renderDrilldown(weeks);
          });
          filters.appendChild(button);
        }
        container.appendChild(filters);
      }
      if (batchScopes.length > 0) {
        const scopes = batchScopes.sort((a, b) =>
          (a.runLabel || '').localeCompare(b.runLabel || '') || a.mode.localeCompare(b.mode)
          || a.target.localeCompare(b.target) || (a.batch || '').localeCompare(b.batch || '', undefined, { numeric: true }));
        for (const scope of scopes) {
          const group = el('section', 'batch-group');
          const title = 'Batch ' + scope.batch;
          group.appendChild(el('h3', 'batch-title', title));
          group.appendChild(el('p', 'subtitle', scope.mode + ' / ' + scope.target
            + (scope.channel ? ' / ' + scope.channel : '') + (scope.runLabel ? ' / ' + scope.runLabel : ' / original run')
            + ' · ' + scope.status + ' · updated ' + formatTime(scope.updatedAt)));
          const grid = el('div', 'cp-grid');
          for (const cp of scope.checkpoints) {
            const dimmed = selectedFilter !== 'all' && checkpointGroup(cp) !== selectedFilter;
            const card = el('div', dimmed ? 'cp-card dimmed' : 'cp-card');
            const top = el('div', 'cp-top');
            top.appendChild(el('span', 'mono', cp.id));
            top.appendChild(el('span', 'badge ' + cp.outcome, cp.outcome));
            card.appendChild(top);
            card.appendChild(el('div', '', cp.name));
            const meta = 'Status: ' + cp.status + ' | Attempts: ' + cp.attempts + (cp.error ? ' | ' + cp.error : '');
            card.appendChild(el('div', 'card-sub', meta));
            if (cp.detail) card.appendChild(el('div', 'card-sub', cp.detail));
            grid.appendChild(card);
          }
          group.appendChild(grid);
          container.appendChild(group);
        }
      } else {
        container.appendChild(el('div', 'empty', 'No batch checkpoints recorded for this week and filter.'));
      }
      const unbatched = week.checkpoints.length - batchScopes.length;
      if (unbatched > 0) container.appendChild(el('p', 'subtitle', unbatched + ' week-wide or unbatched checkpoint set(s) are outside this batch view.'));
    }

    async function loadDashboard() {
      const params = new URLSearchParams();
      if (modeSelect.value !== 'all') params.set('mode', modeSelect.value);
      if (targetSelect.value !== 'all') params.set('target', targetSelect.value);
      if (weekSelect.value) params.set('week', weekSelect.value);

      const res = await fetch('/api/dashboard?' + params.toString());
      const data = await res.json();
      state.snapshot = data;

      document.getElementById('generated-at').textContent = 'Updated ' + formatTime(data.generatedAt);
      renderWeekOptions(data.availableWeeks, data.filters.week);
      renderKpis(data.weeks);
      renderWeeksTable(data.weeks);
      renderDrilldown(data.weeks);
    }

    modeSelect.addEventListener('change', loadDashboard);
    targetSelect.addEventListener('change', loadDashboard);
    weekSelect.addEventListener('change', () => {
      state.selectedWeek = weekSelect.value || null;
      loadDashboard();
    });
    refreshBtn.addEventListener('click', loadDashboard);

    const initialTarget = new URLSearchParams(location.search).get('target');
    if (['production', 'local', 'local-test'].includes(initialTarget)) targetSelect.value = initialTarget;
    loadDashboard();
  </script>
</body>
</html>
`;

function parseFilter(url: URL): DashboardFilter {
  const rawMode = url.searchParams.get('mode');
  const rawTarget = url.searchParams.get('target');
  const rawWeek = url.searchParams.get('week');

  const mode: Mode | 'all' = rawMode === 'normal' || rawMode === 'test' ? rawMode : 'all';
  const target: Target | 'all' = rawTarget === 'production' || rawTarget === 'local' || rawTarget === 'local-test'
    ? rawTarget
    : 'all';
  const week = rawWeek && rawWeek.trim().length > 0 ? rawWeek.trim() : undefined;

  return { mode, target, ...(week ? { week } : {}) };
}

function formatCliCommand(input: Parameters<typeof launchCommand>[0], root = projectRoot) {
  const launch = launchCommand(input, root);
  const args = launch.args.map(arg => arg === launch.source || arg === launch.decisions
    ? "'" + arg.replace(/['‘’]/g, quote => quote + quote) + "'" : arg);
  return ['node', 'backend/cli.ts', ...args].join(' ');
}

const launchMessages: Record<string, string> = {
  AGENT_BUSY_OR_UNVERIFIED: 'An execution or watcher is active, or process ownership could not be verified.',
  SHARED_WEEKLY_RESOURCE_BUSY_OR_UNVERIFIED: 'Weekly Sync or Moving Master owns a shared resource, or its ownership could not be verified.',
  LAUNCH_ALREADY_RESERVED: 'Another launch request holds the launch reservation.',
  PRODUCTION_CONFIRMATION_REQUIRED: 'Confirm live execution on Production.',
  DATABASE_TARGET_NOT_CONFIGURED: 'The selected database target is missing or its URL does not match the environment.',
  LOCAL_TARGETS_SHARE_DATABASE: 'Local and Local Test resolve to the same database.',
  QUIZ_IMPORT_SOURCE_REQUIRED: 'Choose an approved quiz input file.',
  QUIZ_PREPARE_SOURCE_REQUIRED: 'Enter a quiz document, spreadsheet, or folder path.',
  QUIZ_SOURCE_NOT_FOUND: 'The quiz input path does not exist or has the wrong type.',
  QUIZ_DECISIONS_NOT_FOUND: 'The quiz decisions file does not exist.',
  INVALID_QUIZ_PATH: 'Enter a valid local path.',
  MARKETING_STOP_REQUESTED: 'A stop request is pending. Start the Marketing watcher to clear it and resume polling.',
  MARKETING_WATCHER_NOT_VERIFIED: 'No verified Marketing watcher can receive a graceful stop request.',
};

export function createDashboardRequestHandler(config: AgentConfig, root = projectRoot,
  configFile = path.join(root, 'agent.config.json')): http.RequestListener {
  const customConfig = path.resolve(configFile) !== path.resolve(root, 'agent.config.json');
  const localCommands = Object.fromEntries(Object.entries(launchOptions).filter(([agent]) => !['qa', 'quiz', 'fanCard'].includes(agent)).map(([agent, { defaultMode }]) => [
    agent, formatCliCommand({ agent, target: 'local', action: 'run', mode: defaultMode }),
  ]));
  localCommands.qa = 'node backend/cli.ts qa_agent:run --use-codex --mode investigate_only';
  localCommands.quiz = 'node backend/cli.ts quiz_management_agent:status --target local';
  localCommands.fanCard = 'npm run fan_card_asset_agent:history -- --target local-test';
  return (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` }); res.end(body);
    };
    const json = (status: number, value: unknown) => send(status, 'application/json', JSON.stringify(value));
    const handle = async () => {
      const host = req.headers.host;
      const port = req.socket.localPort;
      if (!host || !['127.0.0.1', 'localhost', '[::1]'].some(name => host === `${name}:${port}` || (port === 80 && host === name))) {
        return json(403, { code: 'LOCAL_ORIGIN_REQUIRED' });
      }
      const origin = `http://${host}`;
      const url = new URL(req.url ?? '/', origin);
      if (url.origin !== origin) return json(403, { code: 'LOCAL_ORIGIN_REQUIRED' });
      const route = url.pathname;
      if (req.method === 'POST' && route === '/api/control-center/launch') {
        if (req.headers.origin !== origin) return json(403, { code: 'LOCAL_ORIGIN_REQUIRED' });
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return json(415, { code: 'JSON_REQUIRED' });
        try {
          let body = '';
          for await (const chunk of req.iterator({ destroyOnReturn: false })) {
            body += chunk;
            if (Buffer.byteLength(body) > 4096) { req.resume(); return json(413, { code: 'LAUNCH_REQUEST_TOO_LARGE' }); }
          }
          const result = await launchAgent(config, JSON.parse(body), configFile, root);
          return json(result.started ? 202 : 500, result);
        } catch (error) {
          const code = error instanceof SyntaxError ? 'INVALID_JSON' : errorCode(error);
          return json(code === 'LOCAL_OPERATION_FAILED' ? 500 : /BUSY|LOCKED|RESERVED|LOCK_ACTIVE/.test(code) ? 409 : 400,
            { code, message: launchMessages[code] });
        }
      }
      if (req.method !== 'GET') return json(405, { code: 'METHOD_NOT_ALLOWED' });
      if (route === '/api/control-center/command') {
        const { agent, target, action, mode, workflow, source, decisions, folder, batchId } = Object.fromEntries(url.searchParams);
        try {
          // Formatting a command is read-only. The launch route checks actual confirmation separately.
          const command = formatCliCommand({ agent, target, action, mode, workflow, source, decisions, folder, batchId, confirmProduction: true }, root);
          return json(200, { command, customConfig });
        } catch (error) {
          return json(400, { code: errorCode(error) });
        }
      }
      if (route === '/api/health') return json(200, { ok: true });
      if (route === '/api/dashboard') return json(200, buildDashboardSnapshot(config, parseFilter(url), root));
      if (route === '/' || route === '/index.html') return send(200, 'text/html', CONTROL_CENTER_HTML);
      if (route === '/weekly-sync') return send(200, 'text/html', DASHBOARD_HTML);
      if (route === '/api/control-center/marketing-status') return json(200, marketingStatus(config, root));
      if (route === '/api/control-center/skipped-new-auto-review-status') return json(200, getSkippedNewAutoReviewStatus(config, root));
      if (!['/api/control-center', '/api/control-center/history', '/api/control-center/artifact'].includes(route)) {
        return json(404, { code: 'NOT_FOUND' });
      }
      const target = (url.searchParams.get('target') ?? 'production') as Target;
      if (!targets.includes(target)) return json(400, { code: 'INVALID_OPERATIONS_TARGET' });
      if (route === '/api/control-center') {
        return json(200, { ...buildControlCenterSnapshot(config, target, root), launchOptions, localCommands, customConfig });
      }
      const agent = url.searchParams.get('agent') as AgentId;
      const mode = (url.searchParams.get('mode') ?? 'live') as RunMode;
      if (!Object.hasOwn(agents, agent) || !supportsTarget(agent, target) || !modes.includes(mode)) {
        return json(400, { code: 'INVALID_ARTIFACT_SCOPE' });
      }
      const id = url.searchParams.get('id');
      const format = url.searchParams.get('format');
      if (route.endsWith('/artifact') && (!id || !safeId.test(id) || !['json', 'report', 'errors', 'review', 'draft'].includes(format ?? ''))) {
        return json(400, { code: 'INVALID_ARTIFACT_REQUEST' });
      }
      if (route.endsWith('/history')) {
        const offset = Number(url.searchParams.get('offset') ?? '0');
        if (!Number.isSafeInteger(offset) || offset < 0) return json(400, { code: 'INVALID_HISTORY_PAGE' });
        const limit = 50;
        const history = agentHistory(config, agent, target, root, Date.now(), { mode, limit: offset + limit + 1 }).reports
          .filter(run => run.mode === mode);
        return json(200, { runs: history.slice(offset, offset + limit), hasMore: history.length > offset + limit });
      }
      const run = findReport(config, agent, target, mode, id!, root);
      if (!run) return json(404, { code: 'RUN_NOT_FOUND' });
      if (format === 'review' || format === 'draft') {
        if (agent !== 'quiz' || !run.details.reviewBatch || !run.sourceRunId) return json(404, { code: 'QUIZ_REVIEW_NOT_FOUND' });
        const directory = quizPreparationPath(config, target, run.sourceRunId, root);
        const artifact = safeRuntimePath(directory, format === 'review' ? 'review.json' : 'draft.json');
        if (!fs.existsSync(artifact)) return json(404, { code: 'QUIZ_REVIEW_NOT_FOUND' });
        if (format === 'draft') res.setHeader('Content-Disposition', 'attachment; filename="quiz-batch-draft.json"');
        return send(200, 'application/json', fs.readFileSync(artifact, 'utf8'));
      }
      if (format === 'json') return json(200, run);
      if (format === 'errors') return send(200, 'text/plain', reportErrors(run));
      return send(200, 'text/plain', run.artifacts.report ? reportMarkdown(run) : `Run ${run.runId}\n\nDomain report unavailable for this run.\n${run.summary}\n`);
    };
    void handle().catch(() => { if (!res.headersSent) json(500, { code: 'DASHBOARD_DATA_UNAVAILABLE' }); else res.end(); });
  };
}

/**
 * Starts the local dashboard HTTP server on 127.0.0.1.
 */
export async function startDashboardServer(
  config: AgentConfig,
  options: DashboardServerOptions = {},
): Promise<RunningDashboardServer> {
  const host = options.host ?? '127.0.0.1';
  requireValue(['127.0.0.1', '::1', 'localhost'].includes(host), 'LOCAL_BIND_REQUIRED');
  const requestedPort = options.port ?? config.server.port;
  const root = options.root ?? projectRoot;
  const server = http.createServer(createDashboardRequestHandler(config, root, options.configFile));

  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      reject(error.code === 'EADDRINUSE' ? new AgentError('SERVER_PORT_IN_USE') : error);
    };
    server.once('error', onError);
    server.listen(requestedPort, host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const port = address.port;
  const url = `http://${host === '::1' ? '[::1]' : host}:${port}`;

  return {
    server,
    url,
    port,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(err => (err ? reject(err) : resolve()));
    }),
  };
}
