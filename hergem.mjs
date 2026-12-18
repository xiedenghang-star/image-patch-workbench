import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const base = 'https://api.lk888.ai/api/v1/';
const exec = promisify(execFile);
const keyPattern = /^[a-z0-9_-]{16,256}$/i;
export const isApiKey = (value) => typeof value === 'string' && keyPattern.test(value);

export class HergemError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function readKeyFromTerminal() {
  if (!process.stdin.isTTY) throw new Error('请在交互式终端输入 Hergem API Key。');
  process.stdout.write('Hergem API Key（输入时隐藏）: ');
  return new Promise((resolve, reject) => {
    let input = '';
    const onData = (data) => {
      for (const char of data.toString()) {
        if (char === '\r' || char === '\n' || char === '\x03') {
          process.stdin.off('data', onData);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdout.write('\n');
          if (char !== '\x03' && keyPattern.test(input)) resolve(input);
          else reject(new Error('未输入有效的 Hergem API Key。'));
          return;
        }
        if (char === '\x7f' || char === '\b') input = input.slice(0, -1);
        else if (/^[a-z0-9_-]$/i.test(char) && input.length < 257) input += char;
      }
    };
    process.stdin.setRawMode(true);
    process.stdin.on('data', onData);
    process.stdin.resume();
  });
}

export async function readWindowsKey() {
  if (process.platform !== 'win32') {
    throw new HergemError('credential_missing', '工作台暂未配置 Hergem API Key。', 401);
  }
  const command = [
    '$ErrorActionPreference = "Stop"',
    '$path = Join-Path $env:LOCALAPPDATA "CodexNanoBanana\x5capi-key.dpapi"',
    'if (!(Test-Path -LiteralPath $path)) { exit 3 }',
    '$secret = ConvertTo-SecureString ([IO.File]::ReadAllText($path).Trim())',
    '(New-Object System.Net.NetworkCredential("", $secret)).Password',
  ].join('; ');
  try {
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, timeout: 10_000, maxBuffer: 16_384,
    });
    const key = stdout.trim();
    if (!keyPattern.test(key)) throw new Error('invalid stored key');
    return key;
  } catch (error) {
    if (error.code === 3) throw new HergemError('credential_missing', '工作台暂未配置 Hergem API Key。', 401);
    throw new HergemError('credential_unreadable', '当前工作台进程无法读取 Windows 中保存的 Hergem 凭据。请用当前终端配置密钥。', 401);
  }
}

function remoteError(status, body, creating) {
  const code = String(body?.code ?? '');
  const note = typeof body?.msg === 'string' ? body.msg.toLowerCase() : typeof body?.message === 'string' ? body.message.toLowerCase() : '';
  if (status === 401 || code === '401') return new HergemError('credential_rejected', 'Hergem 拒绝了这把 API Key。请核对密钥是否有效。', 401);
  if (code === 'recharge_required' || note.includes('recharge_required')) {
    return new HergemError('recharge_required', 'Hergem 要求该账号先完成首次充值。', 403);
  }
  if (status === 402 || code === '402') {
    return new HergemError('insufficient_balance', 'Hergem 返回余额不足。请核对这把密钥对应账号的可用余额。', 402);
  }
  if (status === 403 || code === '403') return new HergemError('access_denied', 'Hergem 拒绝访问。请核对这把密钥的模型权限。', 403);
  if (status === 429 || code === '429') return new HergemError('rate_limited', 'Hergem 请求频率达到限制，请稍后再试。', 429);
  if (creating && (status === 408 || status >= 500)) return uncertainSubmission();
  return new HergemError('provider_rejected', 'Hergem 拒绝了该请求（服务状态 ' + status + '）。');
}

export function uncertainSubmission() {
  return new HergemError('submission_uncertain', 'Hergem 提交结果未确认。请先在服务商任务历史核对，避免重复扣费。');
}

export async function hergem(path, key, payload) {
  const creating = payload !== undefined;
  let response;
  let body;
  try {
    response = await fetch(new URL(path, base), {
      method: creating ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + key, ...(creating ? { 'Content-Type': 'application/json' } : {}) },
      body: creating ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(creating ? 65_000 : 20_000),
      redirect: 'error',
    });
    body = await response.json().catch(() => null);
  } catch {
    if (creating) throw uncertainSubmission();
    throw new HergemError('network_error', '工作台暂时无法连接 Hergem。');
  }
  if (!response.ok || (body?.code != null && !['0', '200'].includes(String(body.code)))) {
    const error = remoteError(response.status, body, creating);
    error.upstreamStatus = response.ok ? Number(body?.code) || response.status : response.status;
    throw error;
  }
  if (!body || typeof body !== 'object') {
    if (creating) throw uncertainSubmission();
    throw new HergemError('provider_response_invalid', 'Hergem 返回了无法读取的状态。');
  }
  return body.data ?? body;
}

export async function connection(key) {
  const account = await hergem('skills/balance', key);
  const balanceEntries = [
    ['available_balance', account.available_balance],
    ['balance', account.balance],
    ['available', account.available],
  ];
  const balanceEntry = balanceEntries.find(([, value]) => (typeof value === 'number' || typeof value === 'string') && /^-?\d+(\.\d+)?$/.test(String(value)));
  const currency = typeof account.currency === 'string' && /^[a-z]{3}$/i.test(account.currency) ? account.currency.toUpperCase() : null;
  return { authenticated: true, balance: balanceEntry ? Number(balanceEntry[1]) : null, currency };
}

export async function downloadImage(value) {
  const resource = Array.isArray(value) ? value[0] : value;
  let url;
  try { url = new URL(resource); } catch { throw new HergemError('missing_image', 'Hergem 尚未返回可下载的图片。'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new HergemError('missing_image', 'Hergem 返回的图片地址无效。');
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error();
    const data = Buffer.from(await response.arrayBuffer());
    const imageType = response.headers.get('content-type')?.split(';')[0];
    const type = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(imageType) ? imageType : 'application/octet-stream';
    return { data, type };
  } catch {
    throw new HergemError('image_download_failed', '暂时无法下载 Hergem 结果，可以继续查询同一任务。');
  }
}
