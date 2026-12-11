/**
 * Shape and bounds for fan-card-review-inspection-v1.
 * Keep this module identical in MH Edge and the Operations Agent.
 */
export const INSPECTION_VERSION = 'fan-card-review-inspection-v1';
export const INSPECTION_LIMIT = 768 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha = /^[0-9a-f]{64}$/;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const sharpness = [
  'subj_native_lap_var', 'subj_native_tenengrad', 'subj_norm_lap_var',
  'face_native_lap_var', 'face_native_tenengrad',
] as const;
const boxes = ['fg_bbox', 'primary_face'] as const;
const boxFields = boxes.flatMap((prefix) => ['x', 'y', 'w', 'h'].map((axis) => prefix + '_' + axis)).join(' ');

type BoxPrefix = typeof boxes[number];
type BoxAxis = 'x' | 'y' | 'w' | 'h';

export type InspectionMetrics = Record<typeof sharpness[number], number | null>
  & Record<`${BoxPrefix}_${BoxAxis}`, number | null>
  & {
    metric_algorithm: 'approved_sharpness_audit';
    metric_version: '1.0.0';
    width: number;
    height: number;
    face_count: number | null;
    mh_side_by_side_upscale: number | null;
    potential_pixelation_flag: boolean | null;
  };

export type InspectionItem = { asset_id: string; content_sha256: string; metrics: InspectionMetrics | null };
export type ArtistCoverage = { artist_key: string; total: number; current_approved: number; keep: number; reject: number; undecided: number };
export type InspectionCoverage = { source_scope: 'yci_operational_workspace_v2'; as_of: string; artists: ArtistCoverage[] };
export type InspectionDocument = {
  contract_version: typeof INSPECTION_VERSION;
  batch_id: string;
  manifest_sha256: string;
  items: InspectionItem[];
  coverage: InspectionCoverage | null;
  metadata_sha256: string;
};

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function fields(input: unknown, list: string): Record<string, unknown> {
  const keys = list.split(' ');
  requireValid(input && typeof input === 'object' && !Array.isArray(input)
    && Object.keys(input).length === keys.length && keys.every((key) => Object.hasOwn(input, key)), 'Unexpected inspection fields');
  return input as Record<string, unknown>;
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function boundedMeasure(value: unknown, allowZero = true) {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value <= 1e12
    && (value > 0 || (allowZero && value === 0)));
}

function validateMetrics(input: unknown) {
  if (input === null) return;
  const data = fields(input, 'metric_algorithm metric_version width height face_count mh_side_by_side_upscale potential_pixelation_flag '
    + boxFields + ' ' + sharpness.join(' '));
  const { width, height, face_count, potential_pixelation_flag } = data;
  requireValid(data.metric_algorithm === 'approved_sharpness_audit' && data.metric_version === '1.0.0'
    && integer(width, 1, 16384) && integer(height, 1, 16384)
    && (face_count === null || integer(face_count, 0, 1000))
    && (potential_pixelation_flag === null || typeof potential_pixelation_flag === 'boolean')
    && boundedMeasure(data.mh_side_by_side_upscale, false) && sharpness.every((name) => boundedMeasure(data[name])),
  'Invalid inspection measurements');
  for (const prefix of boxes) {
    const x = data[prefix + '_x'];
    const y = data[prefix + '_y'];
    const w = data[prefix + '_w'];
    const h = data[prefix + '_h'];
    requireValid([x, y, w, h].every((value) => value === null)
      || (integer(x, 0, width - 1) && integer(y, 0, height - 1) && integer(w, 1, width - x)
        && integer(h, 1, height - y) && (prefix !== 'primary_face' || (typeof face_count === 'number' && face_count > 0))),
    'Invalid inspection rectangle');
  }
}

function validateCoverage(input: unknown) {
  if (input === null) return;
  const { source_scope, as_of, artists } = fields(input, 'source_scope as_of artists');
  requireValid(source_scope === 'yci_operational_workspace_v2' && typeof as_of === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(as_of)
    && Number.isFinite(Date.parse(as_of)) && new Date(as_of).toISOString() === as_of
    && Array.isArray(artists) && artists.length >= 1 && artists.length <= 500, 'Invalid inspection coverage scope');
  let previous = '';
  for (const entry of artists) {
    const { artist_key, total, current_approved, keep, reject, undecided } = fields(entry, 'artist_key total current_approved keep reject undecided');
    requireValid(typeof artist_key === 'string' && artist_key.length <= 160 && slug.test(artist_key) && artist_key > previous
      && integer(total, 1, 10000000) && integer(current_approved, 0, total) && integer(keep, 0, total)
      && integer(reject, 0, total) && integer(undecided, 0, total) && keep + reject + undecided === total,
    'Invalid inspection coverage counts');
    previous = artist_key;
  }
}

export function inspectionShape(input: unknown): InspectionDocument {
  const { contract_version, batch_id, manifest_sha256, items, coverage, metadata_sha256 } =
    fields(input, 'contract_version batch_id manifest_sha256 items coverage metadata_sha256');
  requireValid(contract_version === INSPECTION_VERSION && typeof batch_id === 'string' && uuid.test(batch_id)
    && typeof manifest_sha256 === 'string' && sha.test(manifest_sha256)
    && typeof metadata_sha256 === 'string' && sha.test(metadata_sha256)
    && Array.isArray(items) && items.length >= 1 && items.length <= 500, 'Invalid inspection manifest');
  let previous = '';
  for (const entry of items) {
    const { asset_id, content_sha256, metrics } = fields(entry, 'asset_id content_sha256 metrics');
    requireValid(typeof asset_id === 'string' && uuid.test(asset_id) && asset_id > previous
      && typeof content_sha256 === 'string' && sha.test(content_sha256), 'Invalid inspection item identity');
    validateMetrics(metrics);
    previous = asset_id;
  }
  validateCoverage(coverage);
  return input as InspectionDocument;
}
