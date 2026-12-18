export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

function ratioUnits(ratio) {
  const [w, h] = ratio.split(':').map(Number);
  let a = w;
  let b = h;
  while (b) [a, b] = [b, a % b];
  return { w: w / a, h: h / a };
}

function ratioSize(unit, scale, maxWidth, maxHeight) {
  const maxScale = Math.floor(Math.min(maxWidth / unit.w, maxHeight / unit.h));
  if (maxScale < 1) return null;
  const steps = clamp(Math.round(scale), 1, maxScale);
  return { w: unit.w * steps, h: unit.h * steps };
}

export function surface(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  return canvas;
}

const imageSources = new WeakMap();

export const imageSource = (image) => imageSources.get(image);

function openImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法读取图片，请换一张 PNG、JPEG 或 WebP。'));
    image.src = source;
  });
}

export async function fileImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = await openImage(url);
    imageSources.set(image, file);
    return image;
  } finally { URL.revokeObjectURL(url); }
}

export async function fetchImage(source, options) {
  const response = await fetch(source, options);
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw Object.assign(new Error(problem.error || '无法加载图片，请稍后重试。'), { status: response.status, code: problem.code });
  }
  return fileImage(await response.blob());
}

export const radians = (angle = 0) => angle * Math.PI / 180;

export function centerOf(rect) {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

export function rotatedVector(x, y, angle) {
  const rad = radians(angle);
  return { x: x * Math.cos(rad) - y * Math.sin(rad), y: x * Math.sin(rad) + y * Math.cos(rad) };
}

export function rotationBounds(w, h, angle) {
  const { x, y } = rotatedVector(1, 0, angle);
  return { w: w * Math.abs(x) + h * Math.abs(y), h: w * Math.abs(y) + h * Math.abs(x) };
}

export function rotationFrame(image, angle) {
  const bounds = rotationBounds(image.width, image.height, angle);
  const w = Math.ceil(bounds.w - 1e-8);
  const h = Math.ceil(bounds.h - 1e-8);
  return { x: (image.width - w) / 2, y: (image.height - h) / 2, w, h, angle: -angle };
}

export function localPoint(point, rect) {
  const center = centerOf(rect);
  const local = rotatedVector(point.x - center.x, point.y - center.y, -(rect.angle || 0));
  return { x: local.x + rect.w / 2, y: local.y + rect.h / 2 };
}

export function moveRatioRect(rect, center, w, h) {
  const rad = radians(rect.angle);
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const halfW = (rect.w * cos + rect.h * sin) / 2;
  const halfH = (rect.w * sin + rect.h * cos) / 2;
  const x = clamp(center.x, halfW, Math.max(halfW, w - halfW)) - rect.w / 2;
  const y = clamp(center.y, halfH, Math.max(halfH, h - halfH)) - rect.h / 2;
  return { ...rect, x: rect.angle ? x : Math.round(x), y: rect.angle ? y : Math.round(y) };
}

export function resizeRatioRect(rect, ratio, w, h, angle = rect.angle || 0) {
  const unit = ratioUnits(ratio);
  const rad = radians(angle);
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const boundW = unit.w * cos + unit.h * sin;
  const boundH = unit.w * sin + unit.h * cos;
  const limit = Math.min((w + 1e-8) / boundW, (h + 1e-8) / boundH);
  const size = ratioSize(unit, Math.sqrt(rect.w * rect.h / (unit.w * unit.h)), limit * unit.w, limit * unit.h);
  if (!size) return null;
  return moveRatioRect({ ...size, angle }, centerOf(rect), w, h);
}

export function dragRotatedRect(anchor, point, ratio, w, h, angle) {
  if (!angle) return dragRect(anchor, point, ratio, w, h);
  const unit = ratioUnits(ratio);
  const delta = rotatedVector(point.x - anchor.x, point.y - anchor.y, -angle);
  const steps = Math.max(1, Math.round(Math.max(Math.abs(delta.x) / unit.w, Math.abs(delta.y) / unit.h)));
  const wanted = { w: unit.w * steps, h: unit.h * steps };
  const offset = rotatedVector(Math.sign(delta.x || 1) * wanted.w / 2, Math.sign(delta.y || 1) * wanted.h / 2, angle);
  return resizeRatioRect({ ...wanted, angle, x: anchor.x + offset.x - wanted.w / 2, y: anchor.y + offset.y - wanted.h / 2 }, ratio, w, h);
}

export function dragRect(start, end, ratio, w, h) {
  const x = Math.round(start.x);
  const y = Math.round(start.y);
  const dx = end.x - x;
  const dy = end.y - y;
  const left = dx < 0 || (dx === 0 && x === w);
  const up = dy < 0 || (dy === 0 && y === h);
  const unit = ratioUnits(ratio);
  const scale = Math.max(Math.abs(dx) / unit.w, Math.abs(dy) / unit.h);
  const size = ratioSize(unit, scale, left ? x : w - x, up ? y : h - y);
  return size ? { x: left ? x - size.w : x, y: up ? y - size.h : y, ...size } : null;
}

export function cover(ctx, image, w, h, placement = {}) {
  const scale = Math.max(w / image.width, h / image.height) * (placement.scale ?? 1);
  const dw = image.width * scale;
  const dh = image.height * scale;
  ctx.drawImage(image, (w - dw) / 2 + (placement.dx ?? 0), (h - dh) / 2 + (placement.dy ?? 0), dw, dh);
}

const masks = new WeakMap();
function renderLayer(layer) {
  const cached = masks.get(layer.rect);
  const { image, dx, dy, scale, strokes, feather } = layer;
  if (cached && cached.image === image && cached.dx === dx && cached.dy === dy
    && cached.scale === scale && cached.strokes === strokes && cached.feather === feather) return cached.result;
  const { w, h } = layer.rect;
  const result = surface(w, h);
  const ctx = result.getContext('2d');
  const mask = surface(w, h);
  const brush = mask.getContext('2d');
  brush.fillRect(0, 0, w, h);
  for (const stroke of layer.strokes) {
    const { points, radius, strength, hardness, erase } = stroke;
    const stamp = surface(radius * 2, radius * 2);
    const ink = stamp.getContext('2d');
    const gradient = ink.createRadialGradient(radius, radius, radius * hardness, radius, radius, radius);
    gradient.addColorStop(0, 'rgba(0,0,0,' + strength + ')');
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    ink.fillStyle = gradient;
    ink.fillRect(0, 0, stamp.width, stamp.height);
    brush.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    for (const point of points) brush.drawImage(stamp, point.x - radius, point.y - radius);
  }
  cover(ctx, layer.image, w, h, layer);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  const fade = Math.min(layer.feather, w / 2, h / 2);
  if (fade > 0) {
    for (const [x0, y0, x1, y1] of [[0, 0, fade, 0], [w, 0, w - fade, 0], [0, 0, 0, fade], [0, h, 0, h - fade]]) {
      const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
      gradient.addColorStop(0, 'transparent');
      gradient.addColorStop(1, 'black');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, w, h);
    }
  }
  masks.set(layer.rect, { image, dx, dy, scale, strokes, feather, result });
  return result;
}

export function compose(canvas, base, layers, frame) {
  const ctx = canvas.getContext('2d');
  const scaleX = canvas.width / frame.w;
  const scaleY = canvas.height / frame.h;
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const center = centerOf(frame);
  ctx.setTransform(scaleX, 0, 0, scaleY, canvas.width / 2, canvas.height / 2);
  ctx.rotate(-radians(frame.angle));
  ctx.translate(-center.x, -center.y);
  ctx.imageSmoothingQuality = 'high';
  if (base) ctx.drawImage(base, 0, 0);
  for (const layer of layers) {
    if (!layer.visible) continue;
    const pivot = centerOf(layer.rect);
    ctx.save();
    ctx.globalAlpha = layer.opacity / 100;
    ctx.translate(pivot.x, pivot.y);
    ctx.rotate(radians(layer.rect.angle));
    ctx.drawImage(renderLayer(layer), -layer.rect.w / 2, -layer.rect.h / 2);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

export function imageDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('无法读取图片。'));
    reader.readAsDataURL(blob);
  });
}

export function thumbnail(image) {
  const tile = surface(72, 56);
  cover(tile.getContext('2d'), image, tile.width, tile.height);
  return tile.toDataURL('image/jpeg', 0.82);
}

export async function pngBlob(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('无法导出这张图片。');
  return blob;
}

export async function savePng(canvas, name) {
  downloadFile(await pngBlob(canvas), name);
}

export function downloadFile(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
