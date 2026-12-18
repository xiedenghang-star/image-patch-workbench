import { defaultModel, getImageModel, ratios } from '../models.mjs';
import { downloadFile, fileImage, imageSource, pngBlob, surface, thumbnail } from './imaging';
import { imageTypes, maxImageBytes } from './asset-controls';
import { packProject, unpackProject } from './project-container';

const format = 'patch-workbench';
const version = 4;
const maxProjectBytes = 256 * 1024 * 1024;
const layerTypes = ['image/png', 'image/jpeg', 'image/webp'];
export const projectExtension = '.patch';

function assert(valid) {
  if (!valid) throw new Error('工程文件已损坏或包含不支持的数据。');
}

function checkSize(bytes) {
  if (bytes > maxProjectBytes) throw new Error('工程文件超过 256 MB。请减少或拆分图层后再保存。');
}

function between(value, min, max) {
  return Number.isFinite(value) && min <= value && value <= max;
}

function validRect(rect, image) {
  return rect && between(rect.x, -12_000, image.width) && between(rect.y, -12_000, image.height)
    && [rect.w, rect.h].every((size) => Number.isInteger(size) && between(size, 1, 12_000))
    && rect.w * rect.h <= 40_000_000 && between(rect.angle ?? 0, -180, 180);
}

function validStroke(stroke) {
  return stroke && between(stroke.radius, 2, 130) && between(stroke.strength, 0, 1) && between(stroke.hardness, 0, 1)
    && typeof stroke.erase === 'boolean' && Array.isArray(stroke.points) && stroke.points.length > 0
    && stroke.points.every((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y));
}

function assetBlob(data, assets, allowedTypes, maxBytes = maxProjectBytes) {
  if (assets) {
    assert(Number.isInteger(data) && data >= 0 && data < assets.length);
    const blob = assets[data];
    assert(blob.size > 0 && blob.size <= maxBytes && allowedTypes.includes(blob.type));
    return blob;
  }
  assert(typeof data === 'string');
  const header = /^data:(image\/[a-z]+);base64,/.exec(data);
  assert(header && allowedTypes.includes(header[1]));
  assert(data.length - header[0].length <= Math.ceil(maxBytes / 3) * 4);
  const bytes = Uint8Array.fromBase64(data.slice(header[0].length));
  assert(bytes.length > 0 && bytes.length <= maxBytes);
  return new Blob([bytes], { type: header[1] });
}

function validImageSize(width, height) {
  return between(width, 1, 32_767) && between(height, 1, 32_767) && width * height <= 80_000_000;
}

async function rasterHeader(blob) {
  const bytes = new Uint8Array(await blob.slice(0, 24).arrayBuffer());
  const head = String.fromCharCode(...bytes);
  if (head.startsWith('\x89PNG\r\n\x1a\n\0\0\0\rIHDR')) return {
    type: 'image/png',
    width: new DataView(bytes.buffer).getUint32(16),
    height: new DataView(bytes.buffer).getUint32(20),
  };
  if (head.startsWith('\xff\xd8\xff')) return { type: 'image/jpeg' };
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return { type: 'image/webp' };
  return { type: null };
}

async function restoreImage(data, assets) {
  const blob = assetBlob(data, assets, assets ? layerTypes : ['image/png']);
  const { type, width, height } = await rasterHeader(blob);
  assert(type === blob.type && (type !== 'image/png' || validImageSize(width, height)));
  const image = await fileImage(blob);
  assert(validImageSize(image.width, image.height));
  return image;
}

function restoreReference(reference, assets) {
  if (reference === null) return null;
  assert(reference && typeof reference.name === 'string');
  const blob = assetBlob(reference.data, assets, imageTypes, maxImageBytes);
  return new File([blob], reference.name, { type: blob.type });
}

async function restoreLayer(layer, base, assets) {
  assert(layer && typeof layer.id === 'string' && typeof layer.name === 'string' && validRect(layer.rect, base)
    && Number.isFinite(layer.dx) && Number.isFinite(layer.dy) && between(layer.scale, 0.6, 1.8)
    && between(layer.feather, 0, 160) && between(layer.opacity, 0, 100) && typeof layer.visible === 'boolean'
    && Array.isArray(layer.strokes) && layer.strokes.every(validStroke));
  const image = await restoreImage(layer.data, assets);
  const { data, ...settings } = layer;
  return { ...settings, image, thumb: thumbnail(image) };
}

export async function openProject(file) {
  checkSize(file.size);
  try {
    const { project, images } = await unpackProject(file);
    assert(project?.format === format);
    if (images ? ![3, version].includes(project.version) : ![1, 2].includes(project.version)) {
      throw new Error('此工程版本暂不支持，请使用兼容版本的 PATCH 打开。');
    }
    const { name, base, baseVisible, layers, candidate, activeId, rect, ratio, angle, prompt, references, resolution, brush } = project;
    const model = project.version === 1 ? defaultModel : project.model;
    const imageAngle = project.imageAngle ?? 0;
    const job = project.job ?? null;
    assert(typeof name === 'string' && typeof baseVisible === 'boolean' && Array.isArray(layers)
      && (activeId === null || typeof activeId === 'string') && ratios.includes(ratio)
      && between(angle, -180, 180) && between(imageAngle, -180, 180) && typeof prompt === 'string' && prompt.length <= 500
      && getImageModel(model)?.sizes.includes(resolution) && Array.isArray(references) && references.length === 4
      && brush && between(brush.radius, 4, 260) && between(brush.hardness, 0, 98) && between(brush.strength, 5, 100));
    const image = await restoreImage(base, images);
    assert(rect === null || validRect(rect, image));
    assert(job === null || (typeof job.providerId === 'string' && /^\d{1,30}$/.test(job.providerId)
      && getImageModel(job.model) && validRect(job.rect, image)));
    const restoredLayers = [];
    for (const layer of layers) restoredLayers.push(await restoreLayer(layer, image, images));
    assert(new Set(restoredLayers.map((layer) => layer.id)).size === restoredLayers.length);
    assert(activeId === null || restoredLayers.some((layer) => layer.id === activeId));
    const restoredCandidate = candidate === null ? null : await restoreLayer(candidate, image, images);
    assert(!restoredLayers.some((layer) => layer.id === restoredCandidate?.id));
    return { image, name, state: {
      baseVisible, layers: restoredLayers, candidate: restoredCandidate, activeId, rect, ratio, angle, imageAngle, job, prompt,
      referenceFiles: references.map((reference) => restoreReference(reference, images)), model, resolution, brush,
    } };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('此工程版本')) throw error;
    throw new Error('无法打开工程文件。请确认文件完整且由 PATCH 保存。', { cause: error });
  }
}

async function storeImage(image) {
  if (!validImageSize(image.width, image.height)) {
    throw new Error('工程中的图片尺寸过大，请缩小图片后再保存。');
  }
  const source = imageSource(image);
  if (source) {
    const header = await rasterHeader(source).catch(() => null);
    if (header?.type && (header.type !== 'image/png' || validImageSize(header.width, header.height))) {
      return source.type === header.type ? source : source.slice(0, source.size, header.type);
    }
  }
  const canvas = surface(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  try { return await pngBlob(canvas); }
  finally { canvas.width = canvas.height = 1; }
}

export async function saveProject(document, { layers, candidate, referenceFiles, job, ...settings }) {
  const assets = [];
  let bytes = 0;
  function addAsset(blob) {
    bytes += blob.size;
    checkSize(bytes);
    return assets.push(blob) - 1;
  }
  async function storeLayer({ image, thumb, ...layer }) {
    return { ...layer, data: addAsset(await storeImage(image)) };
  }

  const base = addAsset(await storeImage(document.image));
  const storedLayers = [];
  for (const layer of layers) {
    storedLayers.push(await storeLayer(layer));
  }
  const references = referenceFiles.map((file) => file && ({ name: file.name, data: addAsset(file) }));
  const file = packProject({
    format, version, name: document.name, base, ...settings, layers: storedLayers,
    candidate: candidate && await storeLayer(candidate), references,
    job: job ? { providerId: job.providerId, model: job.model, rect: job.rect } : null,
  }, assets);
  checkSize(file.size);
  const name = document.projectName ?? (document.name.replace(/\.[^.]+$/, '') || '未命名工程') + projectExtension;
  if (typeof window.patchSaveProject === 'function') {
    const url = URL.createObjectURL(file);
    try {
      const state = await window.patchSaveProject(url, name);
      if (state === 'completed' || state === 'cancelled') return state;
      throw new Error('保存工程失败。请检查磁盘空间或选择其他保存位置。');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  downloadFile(file, name);
  return 'started';
}
