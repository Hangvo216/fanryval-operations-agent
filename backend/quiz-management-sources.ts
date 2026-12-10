import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { read, utils } from 'xlsx';
import type { AgentConfig } from './config.ts';
import { hash, normalize, object, payloadFromRow, uuid } from './quiz-management-model.ts';
import type { SourceQuestion, SourceRef } from './quiz-management-model.ts';

export interface SourceDocument {
  filename: string;
  sha256: string;
  format: string;
  issues: string[];
  questions: SourceQuestion[];
}

const formats = new Set(['.json', '.csv', '.tsv', '.xlsx', '.xlsm', '.xls', '.docx', '.txt', '.sql']);
const maxBytes = 20 * 1024 * 1024;
const difficulty = new Map([
  ['dễ', 'easy'], ['trung bình', 'medium'], ['khó', 'hard'],
  ['rất khó', 'very_hard'], ['fan cứng', 'true_fan'],
]);
const string = (value: unknown) => typeof value === 'string' && value.length ? value : undefined;
const artistSelectors = (value: Record<string, unknown>) => ({
  artistId: string(value.artist_id),
  artistName: string(value.artist_name),
  artistSlug: string(value.artist_slug),
  quizId: string(value.quiz_id),
});

export function discoverSources(roots: string[], state: string) {
  const files = new Set<string>();
  const visit = (candidate: string, explicit: boolean) => {
    const stat = fs.lstatSync(candidate);
    if (stat.isSymbolicLink()) return;
    const filename = fs.realpathSync(candidate);
    const relative = path.relative(state, filename);
    if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
      if (explicit) throw Error('QUIZ_SOURCE_INSIDE_STATE');
      return;
    }
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(filename, { withFileTypes: true })) {
        if (child.name.startsWith('.') || ['node_modules', 'runtime', 'secrets'].includes(child.name)) continue;
        visit(path.join(filename, child.name), false);
      }
    } else if (stat.isFile() && (explicit || formats.has(path.extname(filename).toLowerCase()))) {
      files.add(filename);
    }
  };
  for (const root of roots) visit(path.resolve(root), true);
  return [...files].sort();
}

type Reference = (location: string, questionId?: string, originalDocument?: string) => SourceRef;

function fromJson(buffer: Buffer, ref: Reference): SourceQuestion[] {
  const raw: unknown = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''));
  const document = object(raw);
  const questions = Array.isArray(raw) ? raw : document.questions;
  if (!Array.isArray(questions) || !questions.length) throw Error('unrecognized_quiz_json');
  return questions.map((value, index) => {
    const row = object(value);
    return {
      ...artistSelectors({ ...document, ...row }),
      ref: { ...ref('/questions/' + index, string(row.question_id)), questionNumber: questionNumber(row.original_number ?? row.number) },
      approved: row.approved === true,
      payload: row.payload ?? payloadFromRow(row),
    };
  });
}

function questionNumber(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : string(value);
}

const vietnameseHeaders = new Map([
  ['Nghệ sĩ', 'Artist'], ['Câu gốc', 'Question number'], ['Độ khó', 'Difficulty'],
  ['Câu hỏi', 'Question (Vietnamese)'], ['A', 'Option A'], ['B', 'Option B'], ['C', 'Option C'], ['D', 'Option D'],
  ['Đáp án', 'Correct option'], ['Nội dung đáp án', 'Correct answer'], ['Giải thích', 'Explanation (Vietnamese)'],
]);

function fromWorkbook(buffer: Buffer, extension: string, ref: Reference) {
  // raw keeps CSV numbers, option labels and date-like text from being auto-converted.
  const input = ['.csv', '.tsv'].includes(extension) ? buffer.toString('utf8').replace(/^\uFEFF/, '') : buffer;
  const workbook = read(input, { type: typeof input === 'string' ? 'string' : 'buffer',
    raw: true, ...(extension === '.tsv' ? { FS: '\t' } : {}) });
  const questions: SourceQuestion[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name]!;
    if (!sheet['!ref']) continue;
    const start = utils.decode_range(sheet['!ref']).s.r;
    const rows = utils.sheet_to_json<string[]>(sheet, { header: 1, defval: '', raw: false });
    const labels = ['Question (Vietnamese)', 'Option A', 'Option B', 'Option C', 'Option D', 'Correct option'];
    const getHeader = (row: string[]) => {
      const cells = row.map(value => String(value).trim());
      return cells.includes('Câu hỏi') && cells.includes('Đáp án') ? cells.map(value => vietnameseHeaders.get(value) ?? value) : cells;
    };
    const headerIndex = rows.findIndex(row => labels.every(label => getHeader(row).includes(label)));
    if (headerIndex < 0) continue;
    const header = getHeader(rows[headerIndex]!);
    for (const [index, row] of rows.entries()) {
      if (index <= headerIndex || row.every(value => value === '')) continue;
      const cell = (key: string) => row[header.indexOf(key)];
      const selection = String(cell('Correct option') ?? '').trim().toUpperCase();
      const correct = /^[A-D]$/.test(selection) ? 'ABCD'.indexOf(selection) : -1;
      const options = ['A', 'B', 'C', 'D'].map(label => cell('Option ' + label));
      const englishOptions = ['A', 'B', 'C', 'D'].map(label => cell('Option ' + label + ' (English)'));
      const answer = string(cell('Correct answer'));
      const level = string(cell('Difficulty'))?.trim();
      questions.push({
        ref: { ...ref(name + '!row ' + (index + start + 1), string(cell('Question ID'))),
          questionNumber: questionNumber(cell('Question number')) },
        artistId: string(cell('Artist ID')),
        artistName: string(cell('Artist')),
        quizId: string(cell('Quiz ID')),
        approved: String(cell('Review status') ?? '').trim().toLowerCase() === 'approved',
        ...(answer && correct >= 0 && answer !== options[correct] ? { issue: 'answer_index_disagrees_with_answer_text' } : {}),
        payload: {
          question_vi: cell('Question (Vietnamese)'),
          options_vi: options,
          correct_option: correct,
          level: level ? (difficulty.get(normalize(level)) ?? level) : undefined,
          explanation_vi: string(cell('Explanation (Vietnamese)')),
          question_en: string(cell('Question (English)')),
          options_en: englishOptions.some(Boolean) ? englishOptions : undefined,
          explanation_en: string(cell('Explanation (English)')),
        },
      });
    }
  }
  if (!questions.length) throw Error('unrecognized_quiz_workbook');
  return questions;
}

// Parse the identified MH export's VALUES blocks as text. The SQL is never sent to a database.
function fromLegacySql(text: string, ref: Reference) {
  const questions: SourceQuestion[] = [];
  const issues: string[] = [];
  const block = /^WITH (source\w*)\(question_vi,\s*options_vi,\s*correct_option,\s*explanation_vi,\s*level\) AS \(\s*VALUES\s*([\s\S]*?)^\)\s*INSERT INTO public\.quiz_questions\s*\([^)]*\)\s*SELECT\s*'([a-f0-9-]+)'::uuid,\s*question_vi,\s*question_vi,\s*options_vi,\s*options_vi,\s*correct_option,\s*explanation_vi,\s*explanation_vi,\s*level\s*FROM \1\b/gim;
  const row = /\(\s*\$q\$([\s\S]*?)\$q\$\s*,\s*jsonb_build_array\(([\s\S]*?)\)\s*,\s*(\d+)\s*,\s*\$q\$([\s\S]*?)\$q\$\s*,\s*'(easy|medium|hard|very_hard|true_fan)'\s*\)/g;
  let parsedBlocks = 0;
  for (const match of text.matchAll(block)) {
    parsedBlocks++;
    const [, name, values, quizId] = match as unknown as [string, string, string, string];
    const preceding = text.slice(0, match.index).trimEnd().split(/\r?\n/).slice(-4).join('\n');
    const sourceName = /generated from (.+?\.(?:docx|txt))/i.exec(preceding)?.[1];
    if (!uuid.test(quizId) || values.replace(row, '').replace(/[\s,]/g, '')) {
      issues.push('unparsed_sql_rows:' + name);
    }
    for (const item of values.matchAll(row)) {
      const options = [...item[2]!.matchAll(/\$q\$([\s\S]*?)\$q\$/g)].map(option => option[1]!);
      const unexpected = item[2]!.replace(/\$q\$[\s\S]*?\$q\$/g, '').replace(/[\s,]/g, '');
      const line = text.slice(0, match.index + match[0].indexOf(values) + item.index).split(/\r?\n/).length;
      questions.push({
        quizId,
        ref: ref('line ' + line, undefined, sourceName),
        approved: false,
        ...(unexpected ? { issue: 'unparsed_sql_options' } : {}),
        payload: {
          question_vi: item[1], question_en: item[1], options_vi: options, options_en: options,
          correct_option: Number(item[3]), explanation_vi: item[4], explanation_en: item[4], level: item[5],
        },
      });
    }
  }
  if (parsedBlocks !== [...text.matchAll(/^WITH source\w*\(/gim)].length || !questions.length) {
    issues.push('unrecognized_or_partial_legacy_sql');
  }
  return { questions, issues };
}

const docxReader = [
  'import sys, zipfile, io, json, xml.etree.ElementTree as ET',
  'with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:',
  '    item = archive.getinfo("word/document.xml")',
  '    if item.file_size > 20 * 1024 * 1024: raise ValueError("too large")',
  '    document = ET.fromstring(archive.read(item))',
  'w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"',
  'paragraphs = ["".join(n.text or "" if n.tag == w+"t" else "\\n" if n.tag in (w+"br", w+"tab") else "" for n in p.iter()) for p in document.iter(w+"p")]',
  'sys.stdout.buffer.write(json.dumps(paragraphs, ensure_ascii=False).encode("utf-8"))',
].join('\n');

function fromProse(lines: string[], ref: Reference, mapping: Record<string, unknown>) {
  const questions: SourceQuestion[] = [];
  const starts = lines.flatMap((line, index) => {
    const heading = /^(?:[^\p{L}\p{N}]*Câu\s+(\d+)\b\s*[:.)–—-]?\s*|(\d+)[.)]\s*)(.*)$/iu.exec(line.trim());
    return heading ? [{ index, isLabel: Boolean(heading[1]), number: heading[1] ?? heading[2], suffix: heading[3]! }] : [];
  });
  const previous = lines.slice(0, starts[0]?.index ?? 0).filter(line => line.trim());
  const implicitArtist = previous[0]?.match(/^[\p{L}\p{M}\d .-]{2,36}$/u)?.[0];
  for (const [offset, start] of starts.entries()) {
    const body = lines.slice(start.index + 1, starts[offset + 1]?.index)
      .filter(line => line.trim() && !/^\s*(PHẦN\b|[^\p{L}]*LEVEL\b)/iu.test(line));
    const firstOption = body.findIndex(line => /^\s*A[.)]/u.test(line));
    const optionText = firstOption === -1 ? '' : body.slice(firstOption).join('\n')
      .split(/(?:^|\n)[^\p{L}\n]*(?:Đáp án|Giải thích)\s*:/iu)[0]!;
    const options = [...optionText.matchAll(/(?<![\p{L}\p{N}])([A-D])[.)][ \t]*([\s\S]*?)(?=(?:\s|^)[A-D][.)]|$)/gu)];
    const marked = options.filter(item => item[2]!.includes('✅'));
    const key = body.map(line => /Đáp án\s*:\s*([A-D])(?:[.)\s]|$)/iu.exec(line)).find(Boolean)?.[1]?.toUpperCase();
    const answer = key ?? (marked.length === 1 ? marked[0]![1] : undefined);
    const explanation = body.map(line => /Giải thích\s*:\s*(.*)/iu.exec(line)).find(Boolean)?.[1];
    const artistHeading = /^(.*?)\s+[—–-]\s+(DỄ|TRUNG BÌNH|KHÓ|RẤT KHÓ|FAN CỨNG)\b/iu.exec(start.suffix)
      ?? /^(.*?)\s+[—–-]\s+(DỄ|TRUNG BÌNH|KHÓ|RẤT KHÓ|FAN CỨNG)(?=\s|$)/iu.exec(start.suffix);
    const prompt = [
      ...(artistHeading || !start.suffix || (start.isLabel && firstOption > 0) ? [] : [start.suffix]),
      ...body.slice(0, Math.max(0, firstOption)),
    ].join('\n').trim();
    const labels = options.map(item => item[1]).join('');
    questions.push({
      ...artistSelectors(mapping),
      artistName: string(mapping.artist_name) ?? artistHeading?.[1]?.trim() ?? implicitArtist,
      approved: false,
      ref: { ...ref('paragraph/line ' + (start.index + 1)), questionNumber: start.number },
      ...(labels !== 'ABCD' || !answer || (marked.length > 0 && (marked.length !== 1 || marked[0]![1] !== answer))
        ? { issue: 'unrecognized_prose_question_structure' } : {}),
      payload: {
        question_vi: prompt,
        options_vi: options.map(item => item[2]!.replace(/\s*✅\s*$/u, '').trim()),
        correct_option: answer ? 'ABCD'.indexOf(answer) : -1,
        explanation_vi: explanation,
        level: artistHeading ? difficulty.get(normalize(artistHeading[2]!)) : undefined,
      },
    });
  }
  if (!questions.length) throw Error('unrecognized_quiz_prose');
  return questions;
}

export function readSource(config: AgentConfig, filename: string, mappings: Record<string, unknown>): SourceDocument {
  const extension = path.extname(filename).toLowerCase();
  const doc: SourceDocument = { filename, format: extension, sha256: '', issues: [], questions: [] };
  try {
    if (fs.statSync(filename).size > maxBytes) throw Error('source_too_large');
    const content = fs.readFileSync(filename);
    Object.assign(doc, { sha256: hash(content) });
    const ref: Reference = (location, questionId, originalDocument) => ({
      filename, sha256: doc.sha256, location, questionId, originalDocument,
    });
    if (extension === '.json') doc.questions = fromJson(content, ref);
    else if (extension === '.sql') Object.assign(doc, fromLegacySql(content.toString('utf8'), ref));
    else if (extension === '.docx' || extension === '.txt') {
      let lines = content.toString('utf8').split(/\r?\n/);
      if (extension === '.docx') {
        const result = spawnSync(config.sync.executable, [...config.sync.args, '-c', docxReader],
          { input: content, timeout: 15_000, maxBuffer: maxBytes, windowsHide: true });
        if (result.status !== 0) throw Error('docx_extraction_failed');
        lines = JSON.parse(result.stdout.toString('utf8'));
      }
      doc.questions = fromProse(lines, ref, object(mappings[filename] ?? mappings[path.basename(filename)]));
    } else if (formats.has(extension)) doc.questions = fromWorkbook(content, extension, ref);
    else doc.issues.push('unsupported_source_format');
  } catch (error) {
    const known = ['source_too_large', 'docx_extraction_failed', 'unrecognized_quiz_json',
      'unrecognized_quiz_prose', 'unrecognized_quiz_workbook'];
    doc.issues.push(error instanceof Error && known.includes(error.message) ? error.message : 'source_parse_failed');
  }
  return doc;
}
