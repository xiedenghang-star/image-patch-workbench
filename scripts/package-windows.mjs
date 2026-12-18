import { execFile } from 'node:child_process';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import electron from 'electron';

const root = fileURLToPath(new URL('../', import.meta.url));
const release = resolve(root, 'release');
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const name = 'PATCH-' + manifest.version + '-Windows-x64';
const bundle = join(release, name);
const archive = bundle + '.zip';
const runtime = join(bundle, 'runtime');
const resources = join(runtime, 'resources');
const binaryDir = dirname(electron);
const execute = promisify(execFile);

if (process.platform !== 'win32' || process.arch !== 'x64' || basename(electron).toLowerCase() !== 'electron.exe') {
  throw new Error('请在 x64 Windows 环境构建这个便携包。');
}
if (dirname(resolve(bundle)) !== release || !basename(bundle).startsWith('PATCH-')) throw new Error('输出路径无效。');
await mkdir(release, { recursive: true });
await rm(bundle, { recursive: true, force: true });
await rm(archive, { force: true });
await cp(binaryDir, runtime, { recursive: true });
await rename(join(runtime, 'electron.exe'), join(runtime, 'PATCH.exe'));
if (existsSync(join(runtime, 'electron_wer.dll'))) await rename(join(runtime, 'electron_wer.dll'), join(runtime, 'PATCH_wer.dll'));
await rm(join(resources, 'default_app.asar'), { force: true });
const payload = join(resources, 'app');
await mkdir(payload, { recursive: true });
for (const item of ['desktop.mjs', 'desktop.preload.cjs', 'server.mjs', 'hergem.mjs', 'models.mjs', 'dist']) {
  await cp(join(root, item), join(payload, item), { recursive: item === 'dist' });
}
for (const notice of ['LICENSE', 'THIRD-PARTY-NOTICES.txt']) {
  await cp(join(root, notice), join(bundle, notice));
}
await writeFile(join(payload, 'package.json'), JSON.stringify({
  name: 'patch-workbench', productName: 'PATCH', version: manifest.version, type: 'module', main: 'desktop.mjs',
}, null, 2), 'utf8');
// Archives do not carry the Windows ACL needed by Electron's sandbox.
await writeFile(join(bundle, 'Start PATCH.cmd'), [
  '@echo off',
  'setlocal',
  'set "PATCH_RUNTIME=%~dp0runtime"',
  'if not exist "%PATCH_RUNTIME%\\PATCH.exe" (',
  '  echo Extract the entire PATCH ZIP before starting the app.',
  '  pause',
  '  exit /b 1',
  ')',
  '"%SystemRoot%\\System32\\icacls.exe" "%PATCH_RUNTIME%" /grant "*S-1-15-2-1:(OI)(CI)(RX)" /q >nul 2>&1',
  'if errorlevel 1 (',
  '  echo Unable to set read permissions on the PATCH runtime folder.',
  '  echo Move the extracted PATCH folder to a location you own, then try again.',
  '  pause',
  '  exit /b 1',
  ')',
  'start "" "%PATCH_RUNTIME%\\PATCH.exe"',
  '',
].join('\r\n'), 'utf8');
await writeFile(join(bundle, '开始使用.txt'), '\ufeff' + [
  'PATCH 局部改图工作台 · Windows x64',
  '',
  '请先解压整个文件夹，再双击 Start PATCH.cmd。启动脚本会设置 runtime 程序目录所需的 Windows 沙盒读取权限。',
  '首次打开时粘贴自己的 Hergem API Key，点「验证并连接」。连接检查不会提交改图任务。',
  '可勾选记住密钥，由本机系统加密保存。换电脑时，在新设备输入自己的密钥即可。',
  '「稍后设置」可使用内置样图、裁剪和手动导入。使用 Banana2.1、Banana3 或 Banana Pro 需要联网。',
  '模型只接收原尺寸裁剪图和主动添加的参考图。提示词资产库保存在当前设备的应用数据目录。',
  '通过「保存工程」保存可编辑的 .patch 文件。使用「打开文件」载入后，可以继续调整独立图层与蒙版。成品可通过「导出 PNG」另存。',
  '',
].join('\r\n'), 'utf8');
await execute('tar.exe', ['-a', '-cf', archive, '-C', release, name], { windowsHide: true });
console.log(archive);
