import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { AgentError, requireValue } from './config.ts';
import { buildExecutorPrompt } from './qa-contract.ts';
import { assembleQaContext } from './qa-context.ts';
import type { QaAssembledContext } from './qa-context.ts';
import { assertModelInvocationApproved, requiresHumanModelApproval } from './qa-routing.ts';
import type { QaBugCategory, QaModelApprovalGrant } from './qa-routing.ts';
import type { QaContextMode, QaMode, QaProviderName, QaReasoningEffort, QaRequestCase, ResolvedQaConfig } from './qa-types.ts';

const MAX_CAPTURED_LOG_BYTES = 2 * 1024 * 1024;
const BLOCKED_ENV_PATTERNS = [
  /^GOOGLE_APPLICATION_CREDENTIALS$/i,
  /^PRODUCTION_DATABASE_URL$/i,
  /^PROD_SUPABASE_/i,
  /^SUPABASE_SERVICE_ROLE_KEY$/i,
  /^PULSE_/i,
];

export interface QaProviderInvocation {
  provider: QaProviderName;
  mode: QaMode;
  workspaceDir: string;
  requestPath: string;
  evidenceDir: string;
  resultPath: string;
  logDir: string;
  model?: string;
  reasoningEffort?: QaReasoningEffort;
  bugId?: string;
  bugCase?: QaRequestCase;
  category?: QaBugCategory;
  contextMode?: QaContextMode;
  attemptNumber?: number;
  modelApproval?: QaModelApprovalGrant | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface QaProviderTokenUsage {
  input?: number;
  output?: number;
  cached?: number;
  reasoning?: number;
}

export interface QaProviderExecutionResult {
  provider: QaProviderName;
  outcome: 'closed' | 'start-failed' | 'timeout' | 'aborted';
  exitCode: number | null;
  signal: string | null;
  stdoutPath: string;
  stderrPath: string;
  resultExists: boolean;
  rawResultText: string | null;
  possiblyMutated: boolean;
  elapsedMs?: number;
  tokens?: QaProviderTokenUsage;
}

export function parseCodexJsonUsage(stdoutText: string): QaProviderTokenUsage | undefined {
  let input = 0;
  let output = 0;
  let cached = 0;
  let reasoning = 0;
  let found = false;
  for (const rawLine of stdoutText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    try {
      const evt = JSON.parse(line) as { type?: string; usage?: Record<string, unknown> };
      if (evt.type === 'turn.completed' && evt.usage && typeof evt.usage === 'object') {
        if (typeof evt.usage.input_tokens === 'number') { input += evt.usage.input_tokens; found = true; }
        if (typeof evt.usage.output_tokens === 'number') { output += evt.usage.output_tokens; found = true; }
        if (typeof evt.usage.cached_input_tokens === 'number') { cached += evt.usage.cached_input_tokens; found = true; }
        if (typeof evt.usage.reasoning_output_tokens === 'number') { reasoning += evt.usage.reasoning_output_tokens; found = true; }
      }
    } catch {
      // Ignore non-JSON lines
    }
  }
  return found ? { input, output, cached, reasoning } : undefined;
}

export interface QaProviderRunner {
  run(invocation: QaProviderInvocation): Promise<QaProviderExecutionResult>;
}

export function buildSanitizedProviderEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (BLOCKED_ENV_PATTERNS.some(pattern => pattern.test(key))) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

export function redactPotentialSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/(-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----)/g, '[REDACTED_PRIVATE_KEY]');
}

export interface ResolvedProviderCommand {
  executable: string;
  args: string[];
  stdinPrompt: string | null;
  lastMessagePath?: string;
}

export interface ProviderResolveDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  nodeExecutable?: string;
  existsSync?: (p: string) => boolean;
  readFileSync?: (p: string, enc: BufferEncoding) => string;
}

function parseNpmCmdShimEntrypoint(cmdPath: string, readFileSyncFn: (p: string, enc: BufferEncoding) => string): string | null {
  try {
    const content = readFileSyncFn(cmdPath, 'utf8');
    // Match npm-generated shim pattern: "%dp0%\node_modules\...\bin\*.js"
    const match = /"%dp0%\\([^"\r\n]+\.(?:js|mjs|cjs))"/i.exec(content);
    if (!match) return null;
    const rel = match[1]!;
    if (rel.includes('..') || path.isAbsolute(rel)) return null;
    const baseDir = path.dirname(cmdPath);
    const resolved = path.win32.resolve(baseDir, rel);
    const relative = path.win32.relative(baseDir, resolved);
    if (relative.startsWith('..') || path.win32.isAbsolute(relative)) return null;
    return resolved;
  } catch {
    return null;
  }
}

export function resolveProviderExecutable(
  configuredExecutable: string,
  deps: ProviderResolveDeps = {},
): { executable: string; prefixArgs: string[] } {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const nodeExecutable = deps.nodeExecutable ?? process.execPath;
  const existsSyncFn = deps.existsSync ?? fs.existsSync;
  const readFileSyncFn = deps.readFileSync ?? ((p: string, enc: BufferEncoding) => fs.readFileSync(p, enc));

  const trimmed = configuredExecutable.trim();
  requireValue(
    trimmed.length > 0 && trimmed.length < 1024 && !/[\x00-\x1f;&|<>`$\r\n]/.test(trimmed),
    'INVALID_QA_PROVIDER_EXECUTABLE',
  );

  if (platform !== 'win32') {
    return { executable: trimmed, prefixArgs: [] };
  }

  const lower = trimmed.toLowerCase();
  const isExplicitPath = path.win32.isAbsolute(trimmed) || trimmed.includes('\\') || trimmed.includes('/');

  if (isExplicitPath) {
    requireValue(path.win32.isAbsolute(trimmed), 'QA_PROVIDER_EXECUTABLE_UNTRUSTED');
    if (lower.endsWith('.exe')) {
      requireValue(existsSyncFn(trimmed), 'QA_PROVIDER_EXECUTABLE_NOT_FOUND');
      return { executable: trimmed, prefixArgs: [] };
    }
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
      requireValue(existsSyncFn(trimmed), 'QA_PROVIDER_EXECUTABLE_NOT_FOUND');
      return { executable: nodeExecutable, prefixArgs: [trimmed] };
    }
    if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
      requireValue(existsSyncFn(trimmed), 'QA_PROVIDER_EXECUTABLE_NOT_FOUND');
      const jsEntry = parseNpmCmdShimEntrypoint(trimmed, readFileSyncFn);
      requireValue(jsEntry && existsSyncFn(jsEntry), 'QA_PROVIDER_EXECUTABLE_UNSUPPORTED_SHIM');
      return { executable: nodeExecutable, prefixArgs: [jsEntry] };
    }
    throw new AgentError('QA_PROVIDER_EXECUTABLE_UNSUPPORTED');
  }

  requireValue(/^[A-Za-z0-9._-]+$/.test(trimmed), 'INVALID_QA_PROVIDER_EXECUTABLE');
  const rawPath = env.PATH ?? env.Path ?? '';
  const pathDirs = rawPath.split(';').map(d => d.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const baseName = trimmed.replace(/\.(exe|cmd|bat|ps1)$/i, '');

  for (const dir of pathDirs) {
    const exeCandidate = path.win32.join(dir, `${baseName}.exe`);
    if (existsSyncFn(exeCandidate)) {
      return { executable: exeCandidate, prefixArgs: [] };
    }
    const cmdCandidate = path.win32.join(dir, `${baseName}.cmd`);
    if (existsSyncFn(cmdCandidate)) {
      const jsEntry = parseNpmCmdShimEntrypoint(cmdCandidate, readFileSyncFn);
      if (jsEntry && existsSyncFn(jsEntry)) {
        return { executable: nodeExecutable, prefixArgs: [jsEntry] };
      }
    }
  }

  throw new AgentError('QA_PROVIDER_EXECUTABLE_NOT_FOUND');
}

export function extractJsonResultFromOutput(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  try {
    JSON.parse(trimmed);
    return trimmed;
  } catch {
    // Check for fenced ```json ... ``` block
    const fenceMatch = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(trimmed);
    if (fenceMatch) {
      const candidate = fenceMatch[1]!.trim();
      try {
        JSON.parse(candidate);
        return candidate;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function buildProviderCommand(
  config: ResolvedQaConfig,
  invocation: QaProviderInvocation,
  deps: ProviderResolveDeps = {},
): ResolvedProviderCommand {
  const effectiveContextMode: QaContextMode = invocation.contextMode ?? config.contextMode ?? 'optimized';
  let assembledContext: QaAssembledContext | undefined;
  let promptContextMode: QaContextMode = effectiveContextMode;
  if (effectiveContextMode === 'optimized') {
    try {
      assembledContext = assembleQaContext({
        workspaceDir: invocation.workspaceDir,
        mode: 'optimized',
        qaMode: invocation.mode,
        bugCase: invocation.bugCase,
        category: invocation.category,
      });
    } catch (err) {
      if (err instanceof AgentError && err.code === 'QA_CONTEXT_MISSING_MANDATORY_SOURCE') {
        promptContextMode = 'full';
      } else {
        throw err;
      }
    }
  }

  let prompt = buildExecutorPrompt({
    workspaceDir: invocation.workspaceDir,
    requestPath: invocation.requestPath,
    evidenceDir: invocation.evidenceDir,
    resultPath: invocation.resultPath,
    mode: invocation.mode,
    bugId: invocation.bugId,
    contextMode: promptContextMode,
    context: assembledContext,
  });

  const providerCfg = invocation.provider === 'codex'
    ? config.providers.codex
    : config.providers.antigravity;
  const effectiveModel = invocation.model ?? providerCfg.model;
  const effectiveEffort = invocation.reasoningEffort ?? providerCfg.reasoningEffort;

  if (effectiveModel && requiresHumanModelApproval(effectiveModel)) {
    assertModelInvocationApproved({
      bugId: invocation.bugId ?? '',
      model: effectiveModel,
      effort: effectiveEffort,
      attemptNumber: invocation.attemptNumber ?? 1,
      approval: invocation.modelApproval,
    });
  }

  if (invocation.provider === 'codex') {
    if (invocation.mode === 'remediate_confirmed' && !providerCfg.remediationCapable) {
      throw new AgentError('QA_PROVIDER_REMEDIATION_BLOCKED');
    }
    const resolved = resolveProviderExecutable(providerCfg.executable, deps);
    const sandboxMode = invocation.mode === 'remediate_confirmed' ? 'workspace-write' : 'read-only';
    const lastMessagePath = path.join(invocation.logDir, 'codex-last-message.txt');
    const args = [
      ...resolved.prefixArgs,
      'exec',
      '--sandbox', sandboxMode,
      '-C', invocation.workspaceDir,
      '--color', 'never',
      '--json',
      '-o', lastMessagePath,
    ];
    if (invocation.mode === 'remediate_confirmed') {
      args.push('--add-dir', path.dirname(invocation.resultPath));
    } else {
      prompt += '\n\nIn investigate_only mode (read-only sandbox), do not attempt to write any files. Output the complete v1 JSON result object as your final response message so the trusted AG runner can validate and write it to `result_path`.';
    }
    if (effectiveEffort && !effectiveModel) {
      throw new AgentError('QA_PROVIDER_EFFORT_REQUIRES_MODEL');
    }
    if (effectiveModel) {
      args.push('-m', effectiveModel);
    }
    if (effectiveEffort) {
      args.push('-c', `model_reasoning_effort="${effectiveEffort}"`);
    }
    args.push('-');
    return { executable: resolved.executable, args, stdinPrompt: prompt, lastMessagePath };
  }

  if (invocation.mode === 'remediate_confirmed' && !providerCfg.remediationCapable) {
    throw new AgentError('QA_PROVIDER_REMEDIATION_BLOCKED');
  }
  const resolved = resolveProviderExecutable(providerCfg.executable, deps);
  const agyMode = invocation.mode === 'remediate_confirmed' ? 'accept-edits' : 'plan';
  const args = [
    ...resolved.prefixArgs,
    '--sandbox',
    '--disable-slash-commands',
    '--dangerously-skip-permissions',
    '--mode', agyMode,
    '--add-dir', path.dirname(invocation.resultPath),
  ];
  if (invocation.mode !== 'remediate_confirmed') {
    prompt += '\n\nIn investigate_only mode, do not modify any repository files. Output the complete v1 JSON result object as your final response message (or write it to `result_path`).';
  }
  if (effectiveModel) {
    args.push('--model', effectiveModel);
  }
  args.push('-p', prompt);
  return { executable: resolved.executable, args, stdinPrompt: null };
}

export function createCliProviderRunner(config: ResolvedQaConfig): QaProviderRunner {
  return {
    async run(invocation: QaProviderInvocation): Promise<QaProviderExecutionResult> {
      const { executable, args, stdinPrompt, lastMessagePath } = buildProviderCommand(config, invocation);
      const timeoutMs = invocation.timeoutMs ?? config.providers[invocation.provider].timeoutMs;
      requireValue(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, 'INVALID_QA_PROVIDER_TIMEOUT');

      fs.mkdirSync(invocation.logDir, { recursive: true });
      const stdoutPath = path.join(invocation.logDir, `${invocation.provider}-stdout.log`);
      const stderrPath = path.join(invocation.logDir, `${invocation.provider}-stderr.log`);

      return new Promise<QaProviderExecutionResult>(resolve => {
        const startedAtMs = Date.now();
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let outcome: QaProviderExecutionResult['outcome'] = 'closed';
        let exitCode: number | null = null;
        let exitSignal: string | null = null;
        let done = false;

        const child = spawn(executable, args, {
          cwd: invocation.workspaceDir,
          env: buildSanitizedProviderEnv(),
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          invocation.signal?.removeEventListener('abort', onAbort);

          const stdoutText = redactPotentialSecrets(Buffer.concat(stdoutChunks).toString('utf8'));
          const stderrText = redactPotentialSecrets(Buffer.concat(stderrChunks).toString('utf8'));
          fs.writeFileSync(stdoutPath, stdoutText, { mode: 0o600 });
          fs.writeFileSync(stderrPath, stderrText, { mode: 0o600 });

          if (!fs.existsSync(invocation.resultPath)) {
            const fallbackRaw = lastMessagePath && fs.existsSync(lastMessagePath)
              ? fs.readFileSync(lastMessagePath, 'utf8')
              : invocation.provider === 'antigravity'
                ? stdoutText
                : null;
            const captured = fallbackRaw !== null ? extractJsonResultFromOutput(fallbackRaw) : null;
            if (captured !== null) {
              fs.mkdirSync(path.dirname(invocation.resultPath), { recursive: true });
              fs.writeFileSync(invocation.resultPath, `${captured}\n`, { mode: 0o600 });
            }
          }

          const resultExists = fs.existsSync(invocation.resultPath);
          const rawResultText = resultExists ? fs.readFileSync(invocation.resultPath, 'utf8') : null;
          const possiblyMutated = invocation.mode === 'remediate_confirmed'
            && (outcome === 'timeout' || outcome === 'aborted' || exitCode !== 0 || !resultExists);
          const tokens = invocation.provider === 'codex' ? parseCodexJsonUsage(stdoutText) : undefined;

          resolve({
            provider: invocation.provider,
            outcome,
            exitCode,
            signal: exitSignal,
            stdoutPath,
            stderrPath,
            resultExists,
            rawResultText,
            possiblyMutated,
            elapsedMs: Date.now() - startedAtMs,
            ...(tokens ? { tokens } : {}),
          });
        };

        const onAbort = () => {
          outcome = 'aborted';
          child.kill();
          finish();
        };

        if (invocation.signal) {
          if (invocation.signal.aborted) {
            onAbort();
            return;
          }
          invocation.signal.addEventListener('abort', onAbort, { once: true });
        }

        const timer = setTimeout(() => {
          outcome = 'timeout';
          child.kill();
          finish();
        }, timeoutMs);

        child.stdout.on('data', (chunk: Buffer) => {
          if (stdoutBytes < MAX_CAPTURED_LOG_BYTES) {
            const remaining = MAX_CAPTURED_LOG_BYTES - stdoutBytes;
            stdoutChunks.push(chunk.subarray(0, remaining));
            stdoutBytes += Math.min(chunk.length, remaining);
          }
        });

        child.stderr.on('data', (chunk: Buffer) => {
          if (stderrBytes < MAX_CAPTURED_LOG_BYTES) {
            const remaining = MAX_CAPTURED_LOG_BYTES - stderrBytes;
            stderrChunks.push(chunk.subarray(0, remaining));
            stderrBytes += Math.min(chunk.length, remaining);
          }
        });

        child.on('error', () => {
          outcome = 'start-failed';
          finish();
        });

        child.on('close', (code, signal) => {
          exitCode = code;
          exitSignal = signal;
          finish();
        });

        child.stdin.on('error', () => {});
        if (stdinPrompt !== null) {
          child.stdin.end(stdinPrompt);
        } else {
          child.stdin.end();
        }
      });
    },
  };
}
