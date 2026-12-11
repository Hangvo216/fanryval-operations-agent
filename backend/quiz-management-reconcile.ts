import { compare, decisionKey, hash, levels, normalize, object, payloadHash, resolveArtist, validatePayload } from './quiz-management-model.ts';
import type { Decision, Finding, Master, MasterQuestion, Payload, Snapshot, SourceQuestion, Version } from './quiz-management-model.ts';

export const sourceKey = (source: NonNullable<Version['ref']>) => JSON.stringify([source.filename, source.sha256, source.location]);
export type ReviewedPairs = Map<string, Decision>;

const validatedVersions = new WeakMap<Version, Payload | undefined>();
const comparisons: NonNullable<Parameters<typeof compare>[3]> = new WeakMap();

function comparisonPayload(version: Version) {
  if (!validatedVersions.has(version)) validatedVersions.set(version, version.issue ? undefined : validatePayload(version.payload));
  return validatedVersions.get(version);
}

function relation(artistId: string, left: Version, right: Version, decisions?: ReviewedPairs) {
  const first = comparisonPayload(left);
  const second = comparisonPayload(right);
  if (!first || !second) {
    if (!left.productionId && !right.productionId) return;
    const matchesPrompt = (['question_vi', 'question_en'] as const).some(key => {
      const a = object(left.payload)[key];
      const b = object(right.payload)[key];
      return typeof a === 'string' && typeof b === 'string' && Boolean(normalize(a)) && normalize(a) === normalize(b);
    });
    return matchesPrompt ? 'invalid_production_match' : undefined;
  }
  const review = decisions?.size ? decisions.get(decisionKey(artistId, [left.fingerprint, right.fingerprint])) : undefined;
  const result = compare(first, second, review?.decision, comparisons);
  if (!left.productionId && !right.productionId && review?.decision === 'prefer_version'
    && result === 'conflicting_version') return 'resolved_source_version_conflict';
  return result;
}

export function supersededVersions(artistId: string, versions: Version[], decisions: ReviewedPairs) {
  const superseded = new Set<string>();
  for (const [index, first] of versions.entries()) {
    for (const second of versions.slice(index + 1)) {
      if (relation(artistId, first, second, decisions) !== 'resolved_source_version_conflict') continue;
      const preferred = decisions.get(decisionKey(artistId, [first.fingerprint, second.fingerprint]))?.preferredFingerprint;
      superseded.add(first.fingerprint === preferred ? second.fingerprint : first.fingerprint);
    }
  }
  return superseded;
}

export function reconcileQuiz(
  snapshot: Snapshot, sources: SourceQuestion[], previous: Master[], decisions: ReviewedPairs, timestamp: string,
) {
  const artists = new Map(snapshot.artists.map(artist => [artist.id, artist]));
  const productions = new Map(snapshot.questions.map(row => [row.id, row]));
  const masters = new Map<string, Master>();
  const bySource = new Map<string, MasterQuestion>();
  const findings: Finding[] = [];
  const oldMasters = new Map(previous.map(master => [master.artistId, master]));
  const usedIds = new Set<string>();
  const masterFor = (artistId: string) => {
    if (!masters.has(artistId)) {
      masters.set(artistId, {
        schemaVersion: 1, artistId, artistName: artists.get(artistId)!.name, reconciledAt: timestamp,
        lastSuccessfulImportAt: oldMasters.get(artistId)?.lastSuccessfulImportAt ?? null, questions: [],
      });
    }
    return masters.get(artistId)!;
  };

  function addVersion(artistId: string, version: Version) {
    const master = masterFor(artistId);
    const matches = master.questions.flatMap(question => {
      const reasons = question.versions.map(other => {
        if (other.productionId && other.productionId === version.ref?.questionId?.toLowerCase()) {
          const result = relation(artistId, other, version, decisions);
          return result === 'exact_duplicate' ? result : 'production_id_discrepancy';
        }
        return relation(artistId, other, version, decisions);
      });
      const reason = reasons.find(item => item && item !== 'semantic_candidate');
      return reason ? [{ reason, question }] : [];
    });
    const old = oldMasters.get(artistId)?.questions.find(question => question.versions.some(other =>
      (version.productionId && version.productionId === other.productionId)
      || (version.ref && other.ref && sourceKey(version.ref) === sourceKey(other.ref))
      || (!version.issue && !other.issue && version.fingerprint === other.fingerprint)));
    let question = matches[0]?.question;
    if (!question) {
      const generatedId = hash(JSON.stringify([artistId, version.productionId ?? version.ref?.questionId
        ?? version.fingerprint, version.issue ? version.ref?.location : null]));
      const candidate = old?.id ?? generatedId;
      const id = usedIds.has(candidate) ? hash(JSON.stringify([candidate, version.ref ?? version.productionId])) : candidate;
      usedIds.add(id);
      question = {
        id, status: version.productionId ? 'imported' : 'blocked', payload: version.payload,
        fingerprint: version.fingerprint, productionIds: [], versions: [], batchIds: [], findings: [],
      };
      master.questions.push(question);
    }
    if (old) question.batchIds = [...new Set([...question.batchIds, ...old.batchIds])];
    if (version.productionId) question.productionIds.push(version.productionId);
    if (version.ref) bySource.set(sourceKey(version.ref), question);
    for (const match of matches) {
      const reason = matches.length > 1 ? 'multiple_canonical_matches' : match.reason;
      const entry: Finding = {
        reason, artistId, canonicalId: question.id, matchedCanonicalId: match.question.id,
        productionIds: [...match.question.productionIds], fingerprints: [match.question.fingerprint, version.fingerprint],
        source: version.ref,
      };
      question.findings.push(entry);
      if (match.question !== question) match.question.findings.push(entry);
    }
    if (version.issue) question.findings.push({
      reason: version.issue, artistId, canonicalId: question.id, source: version.ref,
      productionIds: version.productionId ? [version.productionId] : undefined, fingerprints: [version.fingerprint],
    });
    question.versions.push(version);
  }

  for (const quiz of snapshot.quizzes) {
    if (quiz.artist_id && artists.has(quiz.artist_id)) masterFor(quiz.artist_id);
  }
  for (const row of snapshot.questions) {
    if (!row.artist_id || !artists.has(row.artist_id)) {
      findings.push({ reason: 'unmapped_production_question', productionIds: [row.id] });
      continue;
    }
    addVersion(row.artist_id, {
      productionId: row.id, quizId: row.quiz_id, payload: row, fingerprint: payloadHash(row),
      issue: validatePayload(row) ? undefined : 'invalid_existing_production_payload',
    });
  }
  for (const source of sources) {
    const resolution = resolveArtist(source, snapshot, productions);
    if (!resolution.artistId) {
      findings.push({ reason: resolution.reason!, source: source.ref });
      continue;
    }
    addVersion(resolution.artistId, {
      ref: source.ref, quizId: source.quizId, approved: source.approved, payload: source.payload,
      fingerprint: payloadHash(source.payload),
      issue: source.issue ?? (validatePayload(source.payload) ? undefined : 'invalid_source_payload'),
    });
  }

  // Retain the last observed production IDs even if rows are removed outside this agent.
  for (const previousMaster of previous) {
    if (!artists.has(previousMaster.artistId)) continue;
    for (const old of previousMaster.questions) {
      const missing = [...new Set([...old.productionIds, ...(old.historicalProductionIds ?? [])])]
        .filter(id => productions.get(id)?.artist_id !== previousMaster.artistId);
      if (!missing.length) continue;
      const master = masterFor(previousMaster.artistId);
      let matched = master.questions.find(question => question.id === old.id
        || question.versions.some(version => old.versions.some(other => other.fingerprint === version.fingerprint)));
      if (!matched) {
        matched = { ...old, status: 'blocked', productionIds: [], findings: [] };
        master.questions.push(matched);
      }
      matched.historicalProductionIds = [...new Set([...(matched.historicalProductionIds ?? []), ...missing])];
      matched.findings.push({ reason: 'previous_production_records_missing_or_reassigned',
        canonicalId: matched.id, artistId: master.artistId, productionIds: missing });
    }
  }

  const crossArtistIndex = new Map<string, {
    artistId: string;
    question: MasterQuestion;
    version: Version;
  }[]>();
  for (const master of masters.values()) {
    const { questions, artistId } = master;
    for (const [index, left] of questions.entries()) {
      for (const right of questions.slice(index + 1)) {
        let candidate: [Version, Version] | undefined;
        for (const first of left.versions) {
          const second = right.versions.find(other => relation(artistId, first, other, decisions) === 'semantic_candidate');
          if (second) {
            candidate = [first, second];
            break;
          }
        }
        if (candidate) {
          const finding: Finding = {
            reason: 'semantic_candidate', artistId, canonicalId: left.id, matchedCanonicalId: right.id,
            fingerprints: candidate.map(version => version.fingerprint),
            productionIds: [...left.productionIds, ...right.productionIds],
          };
          left.findings.push(finding);
          right.findings.push(finding);
        }
      }
      if (left.productionIds.length > 1) left.findings.push({
        reason: 'multiple_production_records', artistId, canonicalId: left.id, productionIds: left.productionIds,
      });
      if (!left.productionIds.length) {
        const blocked = left.findings.some(finding =>
          !['exact_duplicate', 'confirmed_semantic_duplicate', 'resolved_source_version_conflict'].includes(finding.reason));
        const superseded = supersededVersions(artistId, left.versions, decisions);
        const valid = left.versions.find(version => version.approved && !version.issue && !superseded.has(version.fingerprint)
          && validatePayload(version.payload, true));
        const original = valid ?? left.versions.find(version => !version.issue && !superseded.has(version.fingerprint)
          && validatePayload(version.payload));
        if (!blocked && original) {
          left.status = 'not_imported';
          left.payload = original.payload;
          left.fingerprint = original.fingerprint;
        }
        if (!blocked && !valid) left.findings.push({
          reason: left.versions.some(version => version.approved) ? 'incomplete_import_payload' : 'source_approval_missing',
          artistId, canonicalId: left.id, fingerprints: [left.fingerprint],
        });
      }
      const related = new Set<MasterQuestion>();
      const keys = new Set<string>();
      for (const version of left.versions) {
        const payload = version.issue ? undefined : validatePayload(version.payload);
        if (!payload) continue;
        const promptKeys = [normalize(payload.question_vi), normalize(payload.question_en ?? '')]
          .filter(Boolean).map(prompt => 'prompt:' + prompt);
        const optionsKey = 'options:' + JSON.stringify(payload.options_vi.map(normalize).sort());
        for (const key of [...promptKeys, optionsKey]) {
          if (keys.has(key)) continue;
          keys.add(key);
          const entries = crossArtistIndex.get(key) ?? [];
          for (const other of entries) {
            if (other.artistId === artistId || related.has(other.question)) continue;
            if (key === optionsKey && !relation(artistId, version, other.version)) continue;
            related.add(other.question);
            findings.push({
              reason: 'cross_artist_prompt_similarity', artistId, canonicalId: left.id, matchedCanonicalId: other.question.id,
              productionIds: [...left.productionIds, ...other.question.productionIds],
              fingerprints: [version.fingerprint, other.version.fingerprint],
            });
          }
          entries.push({ artistId, question: left, version });
          crossArtistIndex.set(key, entries);
        }
      }
    }
  }

  const unique = new Set<Finding>(findings);
  for (const master of masters.values()) {
    for (const question of master.questions) {
      for (const finding of question.findings) unique.add(finding);
    }
  }
  return { masters, bySource, findings: [...unique] };
}

export function quizInventory(masters: Iterable<Master>, snapshot: Snapshot) {
  const emptyDifficultyDistribution = { ...Object.fromEntries(levels.map(level => [level, 0])), unknown: 0 };
  const active = new Map([...masters].map(master => [master.artistId, master]));
  return [...snapshot.artists].sort((a, b) => a.id.localeCompare(b.id)).map(artist => {
    const master = active.get(artist.id);
    if (!master) return {
      artistId: artist.id, artistName: artist.name, hasMaster: false, sourceDocumentCount: 0,
      masterCount: 0, productionRecordCount: 0, uniqueProductionCount: 0, documentOnlyCount: 0,
      blockedCount: 0, duplicateCount: 0, conflictCount: 0,
      difficultyDistribution: { ...emptyDifficultyDistribution },
      lastReconciledAt: null, lastSuccessfulImportAt: null,
    };
    const questions = master.questions;
    const production = snapshot.questions.filter(row => row.artist_id === master.artistId);
    const difficultyDistribution: Record<string, number> = { ...emptyDifficultyDistribution };
    for (const question of questions) {
      const level = validatePayload(question.payload)?.level ?? 'unknown';
      difficultyDistribution[level] = (difficultyDistribution[level] ?? 0) + 1;
    }
    return {
      artistId: master.artistId, artistName: master.artistName, hasMaster: true,
      sourceDocumentCount: new Set(questions.flatMap(question => question.versions.flatMap(version =>
        version.ref ? [version.ref.filename] : []))).size,
      masterCount: questions.length, productionRecordCount: production.length,
      uniqueProductionCount: questions.filter(question => question.productionIds.length).length,
      documentOnlyCount: questions.filter(question => !question.productionIds.length
        && question.versions.some(version => version.ref)).length,
      blockedCount: questions.filter(question => question.status === 'blocked').length,
      duplicateCount: new Set(questions.flatMap(question => question.findings)
        .filter(finding => ['exact_duplicate', 'confirmed_semantic_duplicate'].includes(finding.reason))).size,
      conflictCount: new Set(questions.flatMap(question => question.findings).filter(finding =>
        ['conflicting_version', 'conflicting_answer', 'semantic_candidate',
          'multiple_canonical_matches', 'production_id_discrepancy', 'invalid_production_match'].includes(finding.reason))).size,
      difficultyDistribution,
      lastReconciledAt: master.reconciledAt, lastSuccessfulImportAt: master.lastSuccessfulImportAt,
    };
  });
}
