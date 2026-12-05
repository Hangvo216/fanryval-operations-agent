import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentConfig } from './config.ts';
import { projectRoot } from './config.ts';
import type { Mode, Target } from './checkpoint.ts';
import type { DashboardFilter } from './dashboard-data.ts';
import { buildDashboardSnapshot } from './dashboard-data.ts';

export interface DashboardServerOptions {
  port?: number;
  host?: string;
  root?: string;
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
    .cp-card {
      background: var(--panel-alt);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 0.8rem;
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
        <h1>Weekly Sync Agent Dashboard</h1>
        <p class="subtitle" id="generated-at">Loading weekly step runs...</p>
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
        <h2 class="section-title">Steps Run by Week (Pass / Failed / Error)</h2>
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
      return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
    }

    function renderKpis(totals) {
      const container = document.getElementById('kpis');
      container.replaceChildren();

      const items = [
        { label: 'Weeks', value: totals.weeks, sub: totals.totalRuns + ' total runs', cls: '' },
        { label: 'Total Steps Run', value: totals.totalSteps, sub: 'Across all visible runs', cls: '' },
        { label: 'Pass', value: totals.passSteps, sub: totals.passRuns + ' passed runs', cls: 'pass' },
        { label: 'Failed', value: totals.failedSteps, sub: totals.failedRuns + ' failed runs', cls: 'failed' },
        { label: 'Error', value: totals.errorSteps, sub: totals.errorRuns + ' errored runs', cls: 'error' },
        { label: 'Pass Rate', value: totals.passRate + '%', sub: 'Completed / total runs', cls: '' },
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

    function buildBar(week) {
      const track = el('div', 'bar-track');
      const total = week.totalRuns || 0;
      if (total === 0) return track;
      const segments = [
        ['bar-pass', week.passRuns],
        ['bar-failed', week.failedRuns],
        ['bar-error', week.errorRuns],
      ];
      for (const [cls, count] of segments) {
        if (count <= 0) continue;
        const seg = el('div', cls);
        seg.style.width = ((count / total) * 100).toFixed(2) + '%';
        seg.title = cls.replace('bar-', '') + ': ' + count;
        track.appendChild(seg);
      }
      return track;
    }

    function renderWeeksTable(weeks) {
      const container = document.getElementById('weeks-container');
      const label = document.getElementById('week-count-label');
      label.textContent = weeks.length + ' week(s)';
      container.replaceChildren();

      if (weeks.length === 0) {
        container.appendChild(el('div', 'empty', 'No weekly runs found for the selected filters.'));
        return;
      }

      if (!state.selectedWeek || !weeks.some(w => w.week === state.selectedWeek)) {
        state.selectedWeek = weeks[0].week;
      }

      const table = el('table');
      const thead = el('thead');
      const headRow = el('tr');
      for (const h of ['Week', 'Distribution', 'Runs', 'Steps Run', 'Pass', 'Failed', 'Error', 'Pass Rate', 'Error Codes']) {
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
        const barCell = el('td');
        barCell.appendChild(buildBar(w));
        tr.appendChild(barCell);
        tr.appendChild(el('td', '', w.totalRuns));
        tr.appendChild(el('td', '', w.totalSteps));
        tr.appendChild(el('td', '', w.passSteps + ' (' + w.passRuns + ' runs)'));
        tr.appendChild(el('td', '', w.failedSteps + ' (' + w.failedRuns + ' runs)'));
        tr.appendChild(el('td', '', w.errorSteps + ' (' + w.errorRuns + ' runs)'));
        tr.appendChild(el('td', '', w.passRate + '%'));

        const codesText = w.errorCodes.length > 0
          ? w.errorCodes.slice(0, 3).map(c => c.code + ' (' + c.count + ')').join(', ')
          : '—';
        tr.appendChild(el('td', 'mono', codesText));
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
        container.appendChild(el('div', 'empty', 'Select a week above to inspect its step runs and errors.'));
        return;
      }

      title.textContent = 'Week Details: ' + week.week;
      subtitle.textContent = week.totalSteps + ' steps across ' + week.totalRuns + ' run(s)';

      if (week.errorCodes.length > 0) {
        const pills = el('div', 'pill-list');
        for (const item of week.errorCodes) {
          pills.appendChild(el('span', 'pill', item.code + ': ' + item.count));
        }
        container.appendChild(pills);
      }

      if (week.checkpoints && week.checkpoints.length > 0) {
        for (const scope of week.checkpoints) {
          const scopeLabel = el('p', 'subtitle', 'Checkpoints (' + scope.mode + ' / ' + scope.target + (scope.channel ? ' / ' + scope.channel : '') + (scope.runLabel ? ' / ' + scope.runLabel : '') + ')');
          container.appendChild(scopeLabel);
          const grid = el('div', 'cp-grid');
          for (const cp of scope.checkpoints) {
            const card = el('div', 'cp-card');
            const top = el('div', 'cp-top');
            top.appendChild(el('span', 'mono', cp.id));
            top.appendChild(el('span', 'badge ' + cp.outcome, cp.outcome));
            card.appendChild(top);
            card.appendChild(el('div', '', cp.name));
            const meta = 'Status: ' + cp.status + ' | Attempts: ' + cp.attempts + (cp.error ? ' | ' + cp.error : '');
            card.appendChild(el('div', 'card-sub', meta));
            grid.appendChild(card);
          }
          container.appendChild(grid);
        }
      }

      if (week.runs.length === 0) {
        container.appendChild(el('div', 'empty', 'No execution logs recorded for this week.'));
        return;
      }

      const table = el('table');
      const thead = el('thead');
      const headRow = el('tr');
      for (const h of ['Started', 'Mode', 'Target', 'Channel', 'Steps', 'Outcome', 'Error Code', 'Counts (Exp / Act)', 'Duration']) {
        headRow.appendChild(el('th', '', h));
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = el('tbody');
      for (const run of week.runs) {
        const tr = el('tr');
        tr.appendChild(el('td', '', formatTime(run.startedAt) + (run.runLabel ? ' / ' + run.runLabel : '')));
        tr.appendChild(el('td', '', run.mode));
        tr.appendChild(el('td', '', run.target));
        tr.appendChild(el('td', 'mono', run.channel || '—'));
        tr.appendChild(el('td', '', run.totalSteps));

        const badgeTd = el('td');
        badgeTd.appendChild(el('span', 'badge ' + run.outcome, run.outcome));
        tr.appendChild(badgeTd);

        tr.appendChild(el('td', 'mono', run.code || '—'));

        const expText = run.expected ? run.expected.created + '/' + run.expected.updated : '—';
        const actText = run.actual ? run.actual.created + '/' + run.actual.updated : '—';
        tr.appendChild(el('td', 'mono', expText + ' → ' + actText));
        tr.appendChild(el('td', '', formatDuration(run.durationMs)));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      container.appendChild(table);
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
      renderKpis(data.totals);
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

/**
 * Creates the HTTP request handler for the weekly operations dashboard.
 */
export function createDashboardRequestHandler(config: AgentConfig, root = projectRoot): http.RequestListener {
  return (req, res) => {
    const method = req.method ?? 'GET';
    const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (method !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ code: 'METHOD_NOT_ALLOWED' }));
      return;
    }

    if (requestUrl.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (requestUrl.pathname === '/api/dashboard') {
      const snapshot = buildDashboardSnapshot(config, parseFilter(requestUrl), root);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(snapshot));
      return;
    }

    if (requestUrl.pathname === '/' || requestUrl.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DASHBOARD_HTML);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ code: 'NOT_FOUND' }));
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
  const requestedPort = options.port ?? config.server.port;
  const root = options.root ?? projectRoot;
  const server = http.createServer(createDashboardRequestHandler(config, root));

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const port = address.port;
  const url = `http://${host}:${port}`;

  return {
    server,
    url,
    port,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(err => (err ? reject(err) : resolve()));
    }),
  };
}
