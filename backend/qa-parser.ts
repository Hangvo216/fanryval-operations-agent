import { createHash } from 'node:crypto';
import { isSafeRelativeEvidencePath } from './qa-contract.ts';
import type { QaParseIssue, QaReportedStatus, QaRequestCase } from './qa-types.ts';

export interface ParsedReportResult {
  totalCasesObserved: number;
  failedCount: number;
  blockedCount: number;
  passedOrOtherCount: number;
  cases: QaRequestCase[];
  parseIssues: QaParseIssue[];
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeStatus(raw: unknown): QaReportedStatus | 'other' | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (value === 'failed' || value === 'fail' || value === 'error') return 'failed';
  if (value === 'blocked' || value === 'block') return 'blocked';
  if (['passed', 'pass', 'skipped', 'skip', 'not_run'].includes(value)) return 'other';
  return null;
}

export function computeFailureFingerprint(input: {
  muse_test_id: string | null;
  reported_status: QaReportedStatus;
  title: string | null;
  expected_behavior: string | null;
  actual_behavior: string | null;
}): string {
  const payload = JSON.stringify([
    input.muse_test_id ?? '',
    input.reported_status,
    (input.title ?? '').trim().toLowerCase(),
    (input.expected_behavior ?? '').trim().toLowerCase(),
    (input.actual_behavior ?? '').trim().toLowerCase(),
  ]);
  return `fp-${createHash('sha256').update(payload).digest('hex').slice(0, 16)}`;
}

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"' && csvText[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && csvText[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter(r => r.some(c => c.trim().length > 0));
}

function sanitizeEvidenceList(
  rawEvidence: unknown,
  sourceFile: string,
  caseId: string,
  parseIssues: QaParseIssue[],
): string[] {
  const list = Array.isArray(rawEvidence)
    ? rawEvidence
    : typeof rawEvidence === 'string' && rawEvidence.trim().length > 0
      ? rawEvidence.split(';').map(s => s.trim()).filter(Boolean)
      : [];
  const safe: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const normalized = item.trim().replace(/\\/g, '/');
    if (!isSafeRelativeEvidencePath(normalized)) {
      parseIssues.push({
        code: 'UNSAFE_EVIDENCE_PATH_DROPPED',
        message: `Dropped unsafe evidence path '${item}' on case '${caseId}'.`,
        sourceFile,
      });
      continue;
    }
    safe.push(normalized);
  }
  return safe;
}

export function parseMuseJsonReport(
  content: string,
  sourceFile: string,
): ParsedReportResult {
  const parseIssues: QaParseIssue[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    return {
      totalCasesObserved: 0,
      failedCount: 0,
      blockedCount: 0,
      passedOrOtherCount: 0,
      cases: [],
      parseIssues: [{ code: 'MALFORMED_JSON_REPORT', message: `Failed to parse JSON report '${sourceFile}'.`, sourceFile }],
    };
  }

  const rawCases = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).cases))
      ? (parsed as Record<string, unknown>).cases as unknown[]
      : (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).tests))
        ? (parsed as Record<string, unknown>).tests as unknown[]
        : null;

  if (!rawCases) {
    return {
      totalCasesObserved: 0,
      failedCount: 0,
      blockedCount: 0,
      passedOrOtherCount: 0,
      cases: [],
      parseIssues: [{ code: 'UNSUPPORTED_JSON_STRUCTURE', message: `JSON report '${sourceFile}' has no cases/tests array.`, sourceFile }],
    };
  }

  const cases: QaRequestCase[] = [];
  const usedIds = new Set<string>();
  let failedCount = 0;
  let blockedCount = 0;
  let passedOrOtherCount = 0;

  for (let idx = 0; idx < rawCases.length; idx++) {
    const item = rawCases[idx];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      parseIssues.push({ code: 'MALFORMED_CASE_ENTRY', message: `Case entry at index ${idx} is not an object.`, sourceFile });
      continue;
    }
    const rec = item as Record<string, unknown>;
    const status = normalizeStatus(rec.reported_status ?? rec.status ?? rec.result);
    if (status === null) {
      parseIssues.push({ code: 'UNKNOWN_CASE_STATUS', message: `Case at index ${idx} has unrecognized status.`, sourceFile });
      continue;
    }
    if (status === 'other') {
      passedOrOtherCount++;
      continue;
    }
    if (status === 'failed') failedCount++;
    else blockedCount++;

    const rawId = asNullableString(rec.case_id ?? rec.id) ?? `case-${String(idx + 1).padStart(3, '0')}`;
    let caseId = rawId;
    let suffix = 2;
    while (usedIds.has(caseId)) {
      caseId = `${rawId}-${suffix++}`;
    }
    usedIds.add(caseId);

    const museTestId = asNullableString(rec.muse_test_id ?? rec.muse_id ?? rec.test_id);
    const title = asNullableString(rec.title ?? rec.name);
    const expectedBehavior = asNullableString(rec.expected_behavior ?? rec.expected);
    const actualBehavior = asNullableString(rec.actual_behavior ?? rec.actual ?? rec.error);
    const steps = Array.isArray(rec.steps)
      ? rec.steps.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : null;
    const evidence = sanitizeEvidenceList(rec.evidence ?? rec.attachments, sourceFile, caseId, parseIssues);
    const sourceReference = asNullableString(rec.source_reference) ?? `${sourceFile}#case-${idx + 1}`;
    const failureFingerprint = asNullableString(rec.failure_fingerprint) ?? computeFailureFingerprint({
      muse_test_id: museTestId,
      reported_status: status,
      title,
      expected_behavior: expectedBehavior,
      actual_behavior: actualBehavior,
    });

    cases.push({
      case_id: caseId,
      muse_test_id: museTestId,
      reported_status: status,
      title,
      expected_behavior: expectedBehavior,
      actual_behavior: actualBehavior,
      steps,
      evidence,
      source_reference: sourceReference,
      failure_fingerprint: failureFingerprint,
    });
  }

  return {
    totalCasesObserved: rawCases.length,
    failedCount,
    blockedCount,
    passedOrOtherCount,
    cases,
    parseIssues,
  };
}

export function parseMuseCsvReport(
  content: string,
  sourceFile: string,
): ParsedReportResult {
  const parseIssues: QaParseIssue[] = [];
  const rows = parseCsvRows(content.replace(/^\uFEFF/, ''));
  if (rows.length < 2) {
    return {
      totalCasesObserved: 0,
      failedCount: 0,
      blockedCount: 0,
      passedOrOtherCount: 0,
      cases: [],
      parseIssues: [{ code: 'EMPTY_CSV_REPORT', message: `CSV report '${sourceFile}' has no data rows.`, sourceFile }],
    };
  }
  const headers = rows[0]!.map(h => h.trim().toLowerCase());
  const col = (...names: string[]) => headers.findIndex(h => names.includes(h));
  const statusIdx = col('reported_status', 'status', 'result');
  if (statusIdx < 0) {
    return {
      totalCasesObserved: rows.length - 1,
      failedCount: 0,
      blockedCount: 0,
      passedOrOtherCount: 0,
      cases: [],
      parseIssues: [{ code: 'MISSING_STATUS_COLUMN', message: `CSV report '${sourceFile}' is missing a status column.`, sourceFile }],
    };
  }
  const idIdx = col('case_id', 'id');
  const museIdx = col('muse_test_id', 'muse_id', 'test_id');
  const titleIdx = col('title', 'name');
  const expectedIdx = col('expected_behavior', 'expected');
  const actualIdx = col('actual_behavior', 'actual', 'error');
  const stepsIdx = col('steps');
  const evidenceIdx = col('evidence', 'attachments');

  const cases: QaRequestCase[] = [];
  const usedIds = new Set<string>();
  let failedCount = 0;
  let blockedCount = 0;
  let passedOrOtherCount = 0;

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!;
    const status = normalizeStatus(row[statusIdx]);
    if (status === null) {
      parseIssues.push({ code: 'UNKNOWN_CASE_STATUS', message: `Row ${r + 1} has unrecognized status.`, sourceFile });
      continue;
    }
    if (status === 'other') {
      passedOrOtherCount++;
      continue;
    }
    if (status === 'failed') failedCount++;
    else blockedCount++;

    const rawId = (idIdx >= 0 ? asNullableString(row[idIdx]) : null) ?? `case-${String(r).padStart(3, '0')}`;
    let caseId = rawId;
    let suffix = 2;
    while (usedIds.has(caseId)) caseId = `${rawId}-${suffix++}`;
    usedIds.add(caseId);

    const museTestId = museIdx >= 0 ? asNullableString(row[museIdx]) : null;
    const title = titleIdx >= 0 ? asNullableString(row[titleIdx]) : null;
    const expectedBehavior = expectedIdx >= 0 ? asNullableString(row[expectedIdx]) : null;
    const actualBehavior = actualIdx >= 0 ? asNullableString(row[actualIdx]) : null;
    const rawSteps = stepsIdx >= 0 ? asNullableString(row[stepsIdx]) : null;
    const steps = rawSteps ? rawSteps.split('|').map(s => s.trim()).filter(Boolean) : null;
    const evidence = evidenceIdx >= 0
      ? sanitizeEvidenceList(row[evidenceIdx], sourceFile, caseId, parseIssues)
      : [];

    cases.push({
      case_id: caseId,
      muse_test_id: museTestId,
      reported_status: status,
      title,
      expected_behavior: expectedBehavior,
      actual_behavior: actualBehavior,
      steps,
      evidence,
      source_reference: `${sourceFile}#row-${r + 1}`,
      failure_fingerprint: computeFailureFingerprint({
        muse_test_id: museTestId,
        reported_status: status,
        title,
        expected_behavior: expectedBehavior,
        actual_behavior: actualBehavior,
      }),
    });
  }

  return {
    totalCasesObserved: rows.length - 1,
    failedCount,
    blockedCount,
    passedOrOtherCount,
    cases,
    parseIssues,
  };
}

export function parseMuseMarkdownReport(
  content: string,
  sourceFile: string,
): ParsedReportResult {
  const parseIssues: QaParseIssue[] = [];
  const lines = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  let passedOrOtherCount = 0;
  let failedCount = 0;
  let blockedCount = 0;

  for (const line of lines) {
    const totalsMatch = line.match(/Totals:\s*\*\*(\d+)\s+PASS/i);
    if (totalsMatch) {
      passedOrOtherCount = Number(totalsMatch[1]);
      break;
    }
  }

  const cases: QaRequestCase[] = [];
  const usedIds = new Set<string>();
  let inResolvedSection = false;
  let current: {
    heading: string;
    museTestId: string | null;
    title: string | null;
    status: QaReportedStatus | null;
    expected: string | null;
    actual: string | null;
    steps: string[];
    evidence: string[];
    lineNumber: number;
  } | null = null;
  let inReproduce = false;

  const flushCurrent = () => {
    if (!current) return;
    if (current.status === null) {
      parseIssues.push({
        code: 'UNKNOWN_CASE_STATUS',
        message: `Markdown case '${current.heading}' at line ${current.lineNumber} has no valid FAIL/BLOCKED status.`,
        sourceFile,
      });
      current = null;
      return;
    }
    if (current.status === 'failed') failedCount++;
    else blockedCount++;

    const rawId = current.museTestId ?? `case-${String(cases.length + 1).padStart(3, '0')}`;
    let caseId = rawId;
    let suffix = 2;
    while (usedIds.has(caseId)) caseId = `${rawId}-${suffix++}`;
    usedIds.add(caseId);

    cases.push({
      case_id: caseId,
      muse_test_id: current.museTestId,
      reported_status: current.status,
      title: current.title,
      expected_behavior: current.expected,
      actual_behavior: current.actual,
      steps: current.steps.length > 0 ? current.steps : null,
      evidence: current.evidence,
      source_reference: `${sourceFile}#L${current.lineNumber}`,
      failure_fingerprint: computeFailureFingerprint({
        muse_test_id: current.museTestId,
        reported_status: current.status,
        title: current.title,
        expected_behavior: current.expected,
        actual_behavior: current.actual,
      }),
    });
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^##\s+/.test(line)) {
      flushCurrent();
      inReproduce = false;
      inResolvedSection = /^##\s+Resolved\b/i.test(line);
      continue;
    }
    if (inResolvedSection) continue;

    const h3Match = line.match(/^###\s+(.+)$/);
    if (h3Match) {
      flushCurrent();
      inReproduce = false;
      const heading = h3Match[1]!.trim();
      const parts = heading.split(/\s+[—–-]\s+/);
      const museTestId = parts.length >= 2 && /^[A-Za-z0-9_-]+$/.test(parts[0]!.trim())
        ? parts[0]!.trim()
        : null;
      current = {
        heading,
        museTestId,
        title: heading,
        status: null,
        expected: null,
        actual: null,
        steps: [],
        evidence: [],
        lineNumber: i + 1,
      };
      continue;
    }

    if (!current) continue;

    const fieldMatch = line.match(/^-\s+\*\*([A-Za-z ]+):\*\*\s*(.*)$/);
    if (fieldMatch) {
      const label = fieldMatch[1]!.trim().toLowerCase();
      const value = fieldMatch[2]!.trim();
      inReproduce = label === 'reproduce' || label === 'steps';
      if (label === 'status') {
        const normalized = normalizeStatus(value);
        current.status = normalized === 'failed' || normalized === 'blocked' ? normalized : null;
      } else if (label === 'expected') {
        current.expected = asNullableString(value);
      } else if (label === 'actual') {
        current.actual = asNullableString(value);
      } else if (label === 'screenshot' || label === 'evidence') {
        if (value && !/\(not a retrievable file\)/i.test(value) && !/\s/.test(value) && isSafeRelativeEvidencePath(value)) {
          current.evidence.push(value.replace(/\\/g, '/'));
        }
      }
      continue;
    }

    if (inReproduce) {
      const stepMatch = line.match(/^\s+-\s+(?:\d+\.\s*)?(.+)$/);
      if (stepMatch) {
        const step = stepMatch[1]!.trim();
        if (step.length > 0) current.steps.push(step);
      }
    }
  }
  flushCurrent();

  return {
    totalCasesObserved: passedOrOtherCount + failedCount + blockedCount,
    failedCount,
    blockedCount,
    passedOrOtherCount,
    cases,
    parseIssues,
  };
}

export function parseMuseReportFile(fileName: string, bytes: Buffer): ParsedReportResult {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json')) {
    return parseMuseJsonReport(bytes.toString('utf8'), fileName);
  }
  if (lower.endsWith('.csv')) {
    return parseMuseCsvReport(bytes.toString('utf8'), fileName);
  }
  if (lower.endsWith('.md')) {
    return parseMuseMarkdownReport(bytes.toString('utf8'), fileName);
  }
  return {
    totalCasesObserved: 0,
    failedCount: 0,
    blockedCount: 0,
    passedOrOtherCount: 0,
    cases: [],
    parseIssues: [{
      code: 'UNSUPPORTED_REPORT_FORMAT',
      message: `Unsupported Muse report format '${fileName}'. Supported deterministic formats: .json, .csv, .md.`,
      sourceFile: fileName,
    }],
  };
}
