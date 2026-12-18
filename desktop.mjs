import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session } from 'electron';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HergemError, isApiKey } from './hergem.mjs';
import { startWorkbench } from './server.mjs';

const appDir = dirname(fileURLToPath(import.meta.url));
app.setName('PATCH');
app.setAppUserModelId('local.patch.workbench');

const profile = app.commandLine.getSwitchValue('user-data-dir');
if (isAbsolute(profile)) app.setPath('userData', profile);

async function credentials() {
  const path = join(app.getPath('userData'), 'hergem-key.bin');
  let value = null;
  let remembered = false;
  let warning = null;

  async function save(key) {
    if (process.platform === 'linux' || !await safeStorage.isAsyncEncryptionAvailable()) throw new Error('secure storage unavailable');
    const cipher = await safeStorage.encryptStringAsync(key);
    if (!cipher?.length) throw new Error('empty encrypted data');
    const temporary = path + '.' + randomUUID() + '.tmp';
    await mkdir(dirname(path), { recursive: true });
    try {
      await writeFile(temporary, cipher, { flag: 'wx', mode: 0o600 });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  try {
    if (process.platform !== 'linux') {
      const saved = await safeStorage.decryptStringAsync(await readFile(path));
      if (!isApiKey(saved?.result)) throw new Error('invalid saved credential');
      value = saved.result;
      remembered = true;
      if (saved.shouldReEncrypt) await save(value).catch(() => {});
    }
  } catch (error) {
    if (error.code !== 'ENOENT') warning = '系统暂时无法解锁已保存的密钥，请重新输入。';
  }

  const status = () => ({ configured: !!value, remembered, warning });
  return {
    status,
    get() {
      if (!value) throw new HergemError('credential_missing', '请在 API 设置中连接 Hergem。', 401);
      return value;
    },
    async set(key, remember) {
      warning = null;
      if (remember) {
        try {
          await save(key);
          remembered = true;
        } catch {
          await rm(path, { force: true });
          remembered = false;
          warning = '系统无法加密保存密钥，本次运行仍可使用。';
        }
      } else {
        await rm(path, { force: true });
        remembered = false;
      }
      value = key;
      return status();
    },
    async clear() {
      await rm(path, { force: true });
      value = null;
      remembered = false;
      warning = null;
      return status();
    },
  };
}

let window;
let workbench;

function registerProjectSave(workspaceSession) {
  const pending = new Map();
  workspaceSession.on('will-download', (_event, item, contents) => {
    const url = item.getURL();
    const save = pending.get(url);
    if (!save || save.sender !== contents) return;
    clearTimeout(save.timeout);
    pending.delete(url);
    item.setSaveDialogOptions({
      title: '保存 PATCH 工程', defaultPath: join(app.getPath('downloads'), save.filename),
      filters: [{ name: 'PATCH 工程', extensions: ['patch'] }],
    });
    item.once('done', (_event, state) => save.resolve(state));
  });

  ipcMain.handle('patch:save-project', (event, url, name) => {
    const sender = event.sender;
    const origin = workbench.address;
    if (sender !== window?.webContents || event.senderFrame !== sender.mainFrame
      || typeof url !== 'string' || !url.startsWith('blob:' + origin + '/') || pending.has(url)
      || typeof name !== 'string' || !name.toLowerCase().endsWith('.patch')) return 'interrupted';
    const filename = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, -6).slice(0, 180) + '.patch';
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        pending.delete(url);
        resolve('interrupted');
      }, 10_000);
      pending.set(url, { sender, filename, resolve, timeout });
      try {
        sender.downloadURL(url);
      } catch {
        clearTimeout(timeout);
        pending.delete(url);
        resolve('interrupted');
      }
    });
  });
}

function createWindow() {
  window = new BrowserWindow({
    title: 'PATCH · 局部改图工作台',
    width: 1360,
    height: 900,
    minWidth: 660,
    minHeight: 560,
    backgroundColor: '#151618',
    show: false,
    webPreferences: {
      preload: join(appDir, 'desktop.preload.cjs'),
      session: session.fromPartition('patch-workbench'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.on('ready-to-show', () => window?.show());
  window.on('closed', () => { window = null; });
  return window.loadURL(workbench.address);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const accessToken = randomBytes(32).toString('hex');
    workbench = await startWorkbench({
      accessToken, desktopCredentials: await credentials(), promptLibraryPath: join(app.getPath('userData'), 'prompt-library.json'),
    });
    const workspaceSession = session.fromPartition('patch-workbench');
    registerProjectSave(workspaceSession);
    workspaceSession.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    workspaceSession.setPermissionCheckHandler(() => false);
    workspaceSession.webRequest.onBeforeSendHeaders({ urls: [workbench.address + '/*'] }, (details, reply) => {
      reply({ requestHeaders: { ...details.requestHeaders, 'X-Patch-Desktop': accessToken } });
    });
    await createWindow();
    app.on('activate', () => { if (!window) void createWindow(); });
  }).catch(() => {
    dialog.showErrorBox('PATCH 无法启动', '请完整解压 PATCH 文件夹后再打开应用。');
    app.quit();
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => workbench?.server.close());
}
