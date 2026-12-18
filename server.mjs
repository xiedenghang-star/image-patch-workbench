import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connection, downloadImage, hergem, HergemError, isApiKey, readKeyFromTerminal, readWindowsKey, uncertainSubmission } from './hergem.mjs';
import { defaultModel, getImageModel } from './models.mjs';

const root = fileURLToPath(new URL('./', import.meta.url));
const dist = join(root, 'dist');
const maxImageBytes = 10 * 1024 * 1024;
const maxImageTotal = 30 * 1024 * 1024;
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function providerStatus(task) {
  if (task.completed) return task.completed;
  const query = '?task_id=' + encodeURIComponent(task.providerId);
  let result;
  try {
    result = await hergem('skills/task-status' + query, task.key);
  } catch (error) {
    if (!['provider_rejected', 'provider_response_invalid'].includes(error.code)) throw error;
  }
  if (typeof result?.state !== 'string') {
    try {
      result = await hergem('media/status' + query, task.key);
    } catch (error) {
      if (error.upstreamStatus === 404) throw new HergemError('task_not_found', 'Hergem 未找到该任务。请核对任务编号和当前 API Key。', 404);
      throw error;
    }
  }
  if (typeof result.state !== 'string') throw new HergemError('provider_response_invalid', 'Hergem 暂未返回任务状态。');
  if (result.is_final === true && (result.state !== 'success' || resultUrl(result))) task.completed = result;
  return result;
}

function resultUrl(result) {
  return Array.isArray(result.result_url) ? result.result_url[0] : result.result_url;
}

function registerTask(tasks, providerId, key) {
  const id = randomUUID();
  tasks.set(id, { providerId, key });
  return { id, providerId };
}

async function readJson(req, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('请求内容超出允许的大小。');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function imageBytes(image) {
  const match = typeof image === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z\d+/]+={0,2})$/.exec(image);
  if (!match || match[2].length > Math.ceil(maxImageBytes / 3) * 4) throw new Error('每张图片需为 10 MB 以内的 PNG、JPEG、WebP 或 GIF。');
  const data = Buffer.from(match[2], 'base64');
  const head = data.toString('latin1', 0, 12);
  const valid = {
    png: head.startsWith('\x89PNG\r\n\x1a\n'),
    jpeg: head.startsWith('\xff\xd8\xff'),
    webp: head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP',
    gif: head.startsWith('GIF87a') || head.startsWith('GIF89a'),
  };
  if (!valid[match[1]] || data.length > maxImageBytes) throw new Error('图片格式或大小不符合要求。');
  return data.length;
}

async function createTask({ model = defaultModel, image, references = [], prompt, ratio, size }, configuredKey, tasks) {
  const selected = getImageModel(model);
  if (!selected) throw new Error('所选模型不受支持。');
  if (!selected.ratios.includes(ratio) || !selected.sizes.includes(size)) {
    throw new Error(selected.label + ' 不支持当前选区比例或生成分辨率。');
  }
  if (!Array.isArray(references) || references.length > 4
    || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 1000) {
    throw new Error('改图参数无效。');
  }
  const images = [image, ...references];
  if (images.reduce((total, entry) => total + imageBytes(entry), 0) > maxImageTotal) {
    throw new Error('裁剪图和参考图合计不能超过 30 MB。');
  }
  const key = await configuredKey();
  const params = { aspectRatio: ratio, imageSize: size, images, n: 1 };
  if (selected.thinkingLevel) params.thinkingLevel = selected.thinkingLevel;
  const result = await hergem('media/generate', key, {
    model, prompt, params,
  });
  if (!result.task_id) throw uncertainSubmission();
  return registerTask(tasks, String(result.task_id), key);
}

async function readPrompts(path) {
  try {
    const stored = JSON.parse(await readFile(path, 'utf8'));
    if (Array.isArray(stored)) return { entries: stored, initialized: false };
    if (stored?.initialized === true && Array.isArray(stored.entries)) return stored;
    throw new Error('invalid prompt library');
  } catch (error) {
    if (error.code === 'ENOENT') return { entries: [], initialized: false };
    throw new Error('无法读取提示词资产库。');
  }
}

async function savePrompts(path, entries, initialized) {
  if (!Array.isArray(entries) || entries.length > 205 || entries.some((item) => !item
    || typeof item.id !== 'string' || !/^[a-f\d-]{36}$/i.test(item.id)
    || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 60
    || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 500)) {
    throw new Error('提示词模板格式无效，最多可保存 205 条。');
  }
  const normalized = entries.map(({ id, name, text }) => ({ id, name, text }));
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, JSON.stringify(initialized ? { entries: normalized, initialized: true } : normalized), { flag: 'wx' });
    await rename(temporary, path);
  } catch {
    throw new Error('无法保存提示词资产库。');
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function taskImage(task) {
  const result = await providerStatus(task);
  if (result.is_final !== true || result.state !== 'success' || !resultUrl(result)) {
    throw new HergemError('result_not_ready', 'Hergem 任务还没有可下载的结果。', 409);
  }
  try {
    return await downloadImage(resultUrl(result));
  } catch (error) {
    // A new status response may supply a fresh download URL.
    task.completed = null;
    throw error;
  }
}

async function route(req, res, workbench) {
  const { address, accessToken, desktopCredentials, promptLibraryPath, configuredKey, tasks, submitting } = workbench;
  try {
    if (req.headers.host !== new URL(address).host) return send(res, 403, { error: '请使用工作台的本地预览地址。' });
    if (accessToken && req.headers['x-patch-desktop'] !== accessToken) {
      return send(res, 403, { error: '此工作台由桌面应用管理。' });
    }
    const url = new URL(req.url, address);
    if (promptLibraryPath && url.pathname === '/api/prompt-library') {
      const includeState = url.searchParams.get('version') === '2';
      if (req.method === 'GET') {
        const state = await readPrompts(promptLibraryPath);
        return send(res, 200, includeState ? state : state.entries);
      }
      if (req.method !== 'PUT') return send(res, 405, { error: '不支持此操作。' });
      if (req.headers.origin !== address || !req.headers['content-type']?.startsWith('application/json')) {
        return send(res, 403, { error: '请从桌面工作台内操作。' });
      }
      const entries = await readJson(req, 600_000);
      await savePrompts(promptLibraryPath, entries, includeState || (await readPrompts(promptLibraryPath)).initialized);
      return send(res, 200, { saved: true });
    }
    if (desktopCredentials && url.pathname === '/api/settings') {
      if (req.method === 'GET') return send(res, 200, desktopCredentials.status());
      if (req.headers.origin !== address) return send(res, 403, { error: '请从桌面工作台内操作。' });
      if (req.method === 'DELETE') return send(res, 200, await desktopCredentials.clear());
      if (req.method === 'POST' && req.headers['content-type']?.startsWith('application/json')) {
        const body = await readJson(req, 2048);
        const key = typeof body.key === 'string' ? body.key.trim() : null;
        if (!isApiKey(key)) return send(res, 400, { error: '请输入有效格式的 Hergem API Key。' });
        const verified = await connection(key);
        const settings = await desktopCredentials.set(key, body.remember === true);
        return send(res, 200, { ...settings, balance: verified.balance, currency: verified.currency });
      }
      return send(res, 405, { error: '不支持此操作。' });
    }
    if (url.pathname === '/api/generate' && req.method === 'POST') {
      if (req.headers.origin !== address || !req.headers['content-type']?.startsWith('application/json')) {
        return send(res, 403, { error: '请从工作台内提交。' });
      }
      const body = await readJson(req, 42_000_000);
      if (!/^[a-z0-9-]{20,50}$/i.test(body.requestId || '')) return send(res, 400, { error: '缺少请求编号。' });
      if (!submitting.has(body.requestId)) submitting.set(body.requestId, createTask(body, configuredKey, tasks));
      return send(res, 200, await submitting.get(body.requestId));
    }
    if (url.pathname === '/api/tasks/recover' && req.method === 'POST') {
      if (req.headers.origin !== address || !req.headers['content-type']?.startsWith('application/json')) {
        return send(res, 403, { error: '请从工作台内查询。' });
      }
      const { providerId } = await readJson(req, 1024);
      if (typeof providerId !== 'string' || !/^\d{1,30}$/.test(providerId)) {
        return send(res, 400, { error: '请输入 Hergem 的数字任务编号。' });
      }
      const key = await configuredKey();
      for (const [id, task] of tasks) {
        if (task.providerId === providerId && task.key === key) return send(res, 200, { id, providerId });
      }
      return send(res, 200, registerTask(tasks, providerId, key));
    }
    if (req.method !== 'GET') return send(res, 405, { error: '不支持此操作。' });
    if (url.pathname === '/api/connection') {
      return send(res, 200, await connection(await configuredKey()));
    }
    const match = /^\/api\/tasks\/([a-f0-9-]+)(\/image)?$/.exec(url.pathname);
    if (match) {
      const task = tasks.get(match[1]);
      if (!task) return send(res, 404, { code: 'task_session_lost', error: '本地查询会话已结束，请继续查询以重新连接该任务。' });
      if (match[2]) {
        if (!task.file) task.file = taskImage(task).catch((err) => { task.file = null; throw err; });
        const file = await task.file;
        return send(res, 200, file.data, file.type);
      }
      const result = await providerStatus(task);
      return send(res, 200, {
        state: result.state, done: result.is_final === true, progress: result.progress,
        ready: result.is_final === true && result.state === 'success' && !!resultUrl(result),
        model: getImageModel(result.model) ? result.model : null,
      });
    }
    const path = resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    if (!path.startsWith(dist + sep) || !types[extname(path)]) return send(res, 404, { error: '页面不存在。' });
    return send(res, 200, await readFile(path), types[extname(path)]);
  } catch (error) {
    if (error instanceof HergemError) return send(res, error.status, { error: error.message, code: error.code });
    return send(res, error.code === 'ENOENT' ? 404 : 400, { error: error.code ? '无法读取工作台资源。' : error.message });
  }
}

export async function startWorkbench({ port = 0, sessionKey, accessToken, desktopCredentials, promptLibraryPath } = {}) {
  if (!existsSync(join(dist, 'index.html'))) throw new Error('找不到工作台资源，请重新构建或解压应用。');
  const workbench = {
    address: null,
    accessToken,
    desktopCredentials,
    promptLibraryPath,
    configuredKey: desktopCredentials ? () => desktopCredentials.get() : () => sessionKey || readWindowsKey(),
    tasks: new Map(),
    submitting: new Map(),
  };
  const server = createServer((req, res) => route(req, res, workbench));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      workbench.address = 'http://127.0.0.1:' + server.address().port;
      resolve();
    });
  });
  return { server, address: workbench.address };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sessionKey = process.argv.includes('--key-stdin') ? await readKeyFromTerminal() : process.env.HERGEM_API_KEY?.trim();
  const { address } = await startWorkbench({ port: Number(process.env.PATCH_PORT || 4173), sessionKey });
  console.log('PATCH running at ' + address);
}
