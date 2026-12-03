import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { CommandSpec } from './preflight.ts';
import { requireValue } from './config.ts';

export interface SupervisorDiagnostics {
  exitCode: number | null; signal: string | null;
  outcome: 'closed' | 'start-failed' | 'timeout' | 'output-limit';
  stdoutBytes: number; stderrBytes: number; stderrSha256: string;
  warningLines: number; errorLines: number;
}
export interface SupervisorProcessResult { json: unknown; diagnostics: SupervisorDiagnostics }

// Unlike the importer helper, nonzero exits may carry valid rejection/failure
// JSON. Keep both. Never expose raw upstream output or arguments to consumers.
export function runSupervisorProcess(
  command: CommandSpec,
  timeoutMs = 30_000,
  input?: unknown,
  maxStdoutBytes = 1024 * 1024,
): Promise<SupervisorProcessResult> {
  requireValue(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, 'INVALID_SUPERVISOR_TIMEOUT');
  requireValue(Number.isSafeInteger(maxStdoutBytes) && maxStdoutBytes > 0, 'INVALID_SUPERVISOR_OUTPUT_LIMIT');
  return new Promise(resolve => {
    const digest = createHash('sha256');
    const diagnostics: SupervisorDiagnostics = { exitCode: null, signal: null, outcome: 'closed',
      stdoutBytes: 0, stderrBytes: 0, stderrSha256: '', warningLines: 0, errorLines: 0 };
    let output: Buffer[] = [], line = '', done = false;
    const child = spawn(command.executable, command.args, {
      cwd: command.cwd, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const classify = (value: string) => {
      if (/\bWARN(?:ING)?\b/i.test(value)) diagnostics.warningLines++;
      if (/\bERROR\b/i.test(value)) diagnostics.errorLines++;
    };
    const finish = () => {
      if (done) return; done = true; clearTimeout(timer);
      classify(line); line = '';
      diagnostics.stderrSha256 = digest.digest('hex');
      let json: unknown = null;
      if (diagnostics.outcome === 'closed') {
        try { json = JSON.parse(Buffer.concat(output).toString('utf8')); } catch { /* unknown response */ }
      }
      output = [];
      resolve({ json, diagnostics });
    };
    const timer = setTimeout(() => {
      diagnostics.outcome = 'timeout';
      // Parent termination does not prove descendant quiescence. The caller
      // retains an unknown hold; no retry/recovery is performed here.
      child.kill(); finish();
    }, timeoutMs);
    child.stdout.on('data', (bytes: Buffer) => {
      if (done) return;
      diagnostics.stdoutBytes += bytes.length;
      if (diagnostics.stdoutBytes > maxStdoutBytes) {
        diagnostics.outcome = 'output-limit'; child.kill(); finish();
      } else output.push(bytes);
    });
    child.stderr.on('data', (bytes: Buffer) => {
      if (done) return;
      diagnostics.stderrBytes += bytes.length; digest.update(bytes);
      // Bound memory while draining arbitrarily long supervisor logs.
      const lines = (line + bytes.toString('utf8')).split('\n');
      line = lines.pop()!.slice(-4096); lines.forEach(classify);
    });
    child.on('error', () => { diagnostics.outcome = 'start-failed'; finish(); });
    child.on('close', (code, signal) => {
      if (done) return;
      diagnostics.exitCode = code; diagnostics.signal = signal; finish();
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? undefined : JSON.stringify(input));
  });
}
