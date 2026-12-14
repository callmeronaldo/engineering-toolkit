import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveState } from '../core/state.mjs';

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const toolkit = path.join(root, 'toolkit');

export function statePath(cwd) {
  return resolveState(root, cwd);
}

async function toolkitRequest(pi, state, cwd, args, signal, timeout, allowDiagnostics = false) {
  const result = await pi.exec(toolkit, ['--state', state, ...args, '--json'], {
    cwd, signal, timeout, maxBuffer: 8 * 1024 * 1024,
  });
  if (result.killed || result.truncated) throw new Error('Toolkit request timed out, was cancelled or exceeded its output limit');
  let payload;
  try { payload = JSON.parse(result.stdout); } catch { throw new Error('Toolkit returned invalid JSON'); }
  if (!payload?.ok || (result.code !== 0 && !(allowDiagnostics && result.code === 1 && payload.data?.diagnostics?.length))) {
    const code = payload?.error?.code ?? payload?.data?.error?.code ?? payload?.status;
    throw new Error(`Toolkit request failed (${typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : result.code})`);
  }
  return payload;
}

export async function toolkitJson(pi, state, cwd, args, signal, allowDiagnostics = false) {
  return (await toolkitRequest(pi, state, cwd, args, signal, 30000, allowDiagnostics)).data;
}

export async function toolkitRun(pi, state, cwd, module, action, input, signal, timeout) {
  const payload = await toolkitRequest(pi, state, cwd,
    ['run', module, action, '--input', input, '--cwd', cwd, '--timeout', String(timeout)], signal, timeout + 15000);
  if (payload.complete !== true || payload.truncated !== false || payload.module !== module || payload.action !== action) {
    throw new Error(`Incomplete toolkit result: ${module}.${action}`);
  }
  return payload.data;
}
