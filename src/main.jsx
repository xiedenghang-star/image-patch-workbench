import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Icon } from './icons';
import { CredentialsDialog } from './credentials';
import { maxImageBytes, maxImageTotal, PromptLibrary, ReferenceImages } from './asset-controls';
import { centerOf, clamp, compose, dragRotatedRect, fetchImage, fileImage, imageDataUrl, localPoint, moveRatioRect, pngBlob, resizeRatioRect, rotatedVector, rotationBounds, rotationFrame, savePng, surface, thumbnail } from './imaging';
import { defaultModel, defaultSize, imageModels, ratios } from '../models.mjs';
import { openProject, projectExtension, saveProject } from './project';
import './style.css';

const sampleName = '台灯与陶瓶静物.png';
const initialRatio = ratios[0];
const tools = [
  ['crop', '选框', 'V'], ['move', '移动', 'M'], ['eraser', '软擦', 'E'], ['brush', '恢复', 'B'],
];
function wait(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve) => {
    const timer = setTimeout(wake, ms);
    function wake() {
      clearTimeout(timer);
      signal.removeEventListener('abort', wake);
      resolve();
    }
    signal.addEventListener('abort', wake, { once: true });
  });
}
const makeId = () => crypto.randomUUID();
const frameFor = (image) => ({ x: 0, y: 0, w: image.width, h: image.height });
const initialCamera = { x: 0, y: 0, zoom: 1 };

function Button({ icon, children, className = '', ...props }) {
  return <button type="button" className={'button ' + className} {...props}>{icon && <Icon name={icon} />}{children}</button>;
}

function Slider({ label, ariaLabel = label, value, min, max, onChange, onEdit, unit = '', step = 1 }) {
  return <label className="slider"><span>{label}<output>{value}{unit}</output></span>
    <input type="range" aria-label={ariaLabel} min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))}
      onPointerDown={() => onEdit?.()} onKeyDown={(event) => {
        if (!event.repeat && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) onEdit?.();
      }} />
  </label>;
}

function AngleControl({ label, angle, onChange }) {
  const id = useId();
  const [draft, setDraft] = useState(null);
  const min = -180;
  const max = 180;
  return <div className="slider angle-control">
    <div className="angle-heading">
      <label htmlFor={id}>{label}</label>
      <div className="angle-value"><input id={id} type="text" inputMode="decimal" value={draft ?? String(angle)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const value = draft?.trim().replace(',', '.');
          if (value && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && Number.isFinite(Number(value))) {
            onChange(clamp(Number(value), min, max));
          }
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') setDraft(null);
        }} /><span aria-hidden="true">°</span></div>
    </div>
    <input type="range" aria-label={label + '滑块'} min={min} max={max} step={0.1} value={angle}
      onChange={(event) => { setDraft(null); onChange(Number(event.target.value)); }} />
  </div>;
}

async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || '工作台服务暂时无法连接。'), { code: data.code, status: response.status });
  return data;
}

function Editor({ document, active, tabs, openFiles, importFiles, desktop, apiSettings, openApi, report }) {
  const image = document?.image;
  const project = document?.project;
  const [rect, setRect] = useState(() => project ? project.rect : document?.sample ? resizeRatioRect({
    x: image.width * 0.175, y: image.height * 0.265, w: image.width * 0.39, h: image.height * 0.55,
  }, initialRatio, image.width, image.height) : null);
  const [tool, setTool] = useState('crop');
  const [ratio, setRatio] = useState(project?.ratio ?? initialRatio);
  const [angle, setAngle] = useState(project?.angle ?? 0);
  const [imageAngle, setImageAngle] = useState(project?.imageAngle ?? 0);
  const [camera, setCamera] = useState(initialCamera);
  const [middlePanning, setMiddlePanning] = useState(false);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const [layers, setLayers] = useState(project?.layers ?? []);
  const [baseVisible, setBaseVisible] = useState(project?.baseVisible ?? true);
  const [activeId, setActiveId] = useState(project?.activeId ?? null);
  const [candidate, setCandidate] = useState(project?.candidate ?? null);
  const [history, setHistory] = useState([]);
  const [prompt, setPrompt] = useState(project?.prompt ?? '');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [referenceFiles, setReferenceFiles] = useState(project?.referenceFiles ?? [null, null, null, null]);
  const [model, setModel] = useState(project?.model ?? defaultModel);
  const [resolution, setResolution] = useState(project?.resolution ?? defaultSize);
  const [brush, setBrush] = useState(project?.brush ?? { radius: 38, hardness: 30, strength: 65 });
  const [job, setJob] = useState(project?.job ?? null);
  const [recoveryId, setRecoveryId] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [hover, setHover] = useState(null);
  const view = useRef(null);
  const preview = useRef(null);
  const resultInput = useRef(null);
  const importTarget = useRef(null);
  const live = useRef(true);
  const isActive = useRef(active);
  const action = useRef(null);
  const middlePan = useRef(null);
  const workLock = useRef(false);
  const polling = useRef(null);
  const ratioId = useId();
  const promptId = useId();
  const activeLayer = layers.find((layer) => layer.id === activeId) ?? null;

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; polling.current?.abort(); };
  }, []);

  useLayoutEffect(() => { isActive.current = active; }, [active]);
  const selectedModel = imageModels[model];
  const modelSupportsRatio = selectedModel.ratios.includes(ratio);
  const projectState = { rect, ratio, angle, imageAngle, layers, baseVisible, activeId, candidate, prompt, referenceFiles, model, resolution, brush, job };
  const initialState = useRef(projectState);
  const dirty = Object.keys(projectState).some((key) => key !== 'activeId' && projectState[key] !== initialState.current[key]);
  useEffect(() => {
    if (document) report(document.id, { dirty, busy, saving, pending: !!job });
  }, [document, report, dirty, busy, saving, job]);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setArea({ w: width, h: height });
    });
    observer.observe(view.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!image) return;
    const viewport = view.current;
    function wheelZoom(event) {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const box = viewport.getBoundingClientRect();
      const x = event.clientX - box.left - box.width / 2;
      const y = event.clientY - box.top - box.height / 2;
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.height : 1;
      const factor = Math.exp(-clamp(event.deltaY * units, -240, 240) * 0.0018);
      setCamera((previous) => {
        const zoom = clamp(previous.zoom * factor, 0.25, 6);
        if (zoom === previous.zoom) return previous;
        const change = 1 - zoom / previous.zoom;
        return { zoom, x: previous.x + (x - previous.x) * change, y: previous.y + (y - previous.y) * change };
      });
    }
    viewport.addEventListener('wheel', wheelZoom, { passive: false });
    return () => viewport.removeEventListener('wheel', wheelZoom);
  }, [image]);

  const bounds = image && rotationBounds(image.width, image.height, imageAngle);
  const fit = bounds ? Math.max(0.015, Math.min((area.w - (area.w < 520 ? 30 : 110)) / bounds.w, (area.h - 132) / bounds.h, 1)) : 1;
  const { zoom } = camera;
  const stageW = image ? image.width * fit * zoom : 0;
  const stageH = image ? image.height * fit * zoom : 0;
  const displaySize = image ? Math.min(1, 1800 / Math.max(image.width, image.height)) : 1;
  const drawingLayer = action.current?.kind === 'brush' ? action.current.draft : null;

  function paintPreview(override = drawingLayer) {
    if (!image || !preview.current) return;
    const visible = override ? layers.map((layer) => layer.id === override.id ? override : layer) : layers;
    compose(preview.current, baseVisible ? image : null, candidate ? [...visible, candidate] : visible, frameFor(image));
  }

  useLayoutEffect(() => { paintPreview(); }, [image, baseVisible, layers, candidate]);

  function remember(previous = layers) {
    setHistory((items) => [...items.slice(-24), { layers: previous, baseVisible }]);
  }

  function undo() {
    if (!history.length) return;
    const last = history.at(-1);
    setLayers(last.layers);
    setBaseVisible(last.baseVisible);
    setHistory(history.slice(0, -1));
    if (activeId && !last.layers.some((layer) => layer.id === activeId)) setActiveId(last.layers.at(-1)?.id ?? null);
    setNotice('已撤销上一步图层编辑');
  }

  function revise(layer, change, record = false) {
    if (record) remember();
    setLayers((items) => items.map((item) => item.id === layer.id ? { ...item, ...change } : item));
  }

  function setRatioSelection(next) {
    setRatio(next);
    if (!image || !rect) return;
    const resized = resizeRatioRect(rect, next, image.width, image.height);
    setRect(resized);
    if (!resized) setNotice('当前图片太小，无法框选所选比例。');
  }

  function point(event) {
    const box = preview.current.getBoundingClientRect();
    const local = rotatedVector(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2, -imageAngle);
    return { x: image.width / 2 + local.x / (fit * zoom), y: image.height / 2 + local.y / (fit * zoom) };
  }

  function panFromPointer(event, start) {
    setCamera((previous) => ({
      ...previous, x: start.x + event.clientX - start.clientX, y: start.y + event.clientY - start.clientY,
    }));
  }

  function startMiddlePan(event) {
    if (!image || event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    if (action.current || middlePan.current) return;
    middlePan.current = { pointerId: event.pointerId, x: camera.x, y: camera.y, clientX: event.clientX, clientY: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setHover(null);
    setMiddlePanning(true);
  }

  function stopMiddlePan(event) {
    if (middlePan.current?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    middlePan.current = null;
    setMiddlePanning(false);
  }

  function moveMiddlePan(event) {
    const start = middlePan.current;
    if (start?.pointerId !== event.pointerId) return;
    if (!(event.buttons & 4)) {
      stopMiddlePan(event);
      return;
    }
    event.stopPropagation();
    panFromPointer(event, start);
  }

  function updateAngle(degrees, base = rect) {
    const value = Math.round(degrees * 10) / 10;
    setAngle(value);
    if (!base) return;
    if (value === (base.angle || 0)) {
      setRect(base);
      return;
    }
    const rotated = resizeRatioRect(base, ratio, image.width, image.height, value);
    if (rotated) setRect(rotated);
    else {
      setRect(null);
      setNotice('当前图片太小，无法按此角度框选。');
    }
  }

  function start(event) {
    if (event.button !== 0 || !image) return;
    const raw = point(event);
    const p = { x: clamp(raw.x, 0, image.width - 1), y: clamp(raw.y, 0, image.height - 1) };
    const corner = event.target.dataset.corner;
    if (tool === 'crop') {
      if (event.target.dataset.rotate && rect) {
        const center = centerOf(rect);
        action.current = { kind: 'rotate', rect, center, startAngle: Math.atan2(raw.y - center.y, raw.x - center.x) };
      } else if (corner && rect) {
        const center = centerOf(rect);
        const offset = rotatedVector((corner.includes('l') ? 1 : -1) * rect.w / 2, (corner.includes('t') ? 1 : -1) * rect.h / 2, rect.angle);
        action.current = { kind: 'select', origin: { x: center.x + offset.x, y: center.y + offset.y } };
      } else if (event.target.dataset.selection && rect) {
        action.current = { kind: 'selectionMove', origin: p, rect };
      } else {
        action.current = { kind: 'select', origin: p };
        setRect(null);
      }
    } else if (tool === 'move') {
      const local = activeLayer && localPoint(raw, activeLayer.rect);
      const over = local && local.x >= 0 && local.x < activeLayer.rect.w && local.y >= 0 && local.y < activeLayer.rect.h;
      action.current = over && activeLayer.visible && !event.shiftKey
        ? { kind: 'layerMove', origin: raw, layer: activeLayer, layers, moved: false }
        : { kind: 'pan', x: camera.x, y: camera.y, clientX: event.clientX, clientY: event.clientY };
    } else {
      if (!activeLayer || !activeLayer.visible || candidate) {
        setNotice('请先贴回，并选择一个可见的结果图层。');
        return;
      }
      const radius = brush.radius / 2;
      const local = localPoint(raw, activeLayer.rect);
      const stroke = { points: [local], radius, strength: brush.strength / 100 * 0.55, hardness: brush.hardness / 100, erase: tool === 'eraser' };
      const draft = { ...activeLayer, strokes: [...activeLayer.strokes, stroke] };
      action.current = { kind: 'brush', layer: activeLayer, stroke, last: local, draft };
      paintPreview(draft);
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event) {
    if (!image) return;
    const p = point(event);
    const op = action.current;
    if (tool === 'eraser' || tool === 'brush') setHover(p);
    if (!op) return;
    const { width: w, height: h } = image;
    if (op.kind === 'select') {
      const next = dragRotatedRect(op.origin, { x: clamp(p.x, 0, w), y: clamp(p.y, 0, h) }, ratio, w, h, angle);
      if (next) setRect(next);
    } else if (op.kind === 'rotate') {
      const delta = (Math.atan2(p.y - op.center.y, p.x - op.center.x) - op.startAngle) * 180 / Math.PI;
      const value = (op.rect.angle || 0) + delta;
      updateAngle(((value % 360 + 540) % 360) - 180, op.rect);
    } else if (op.kind === 'selectionMove') {
      const center = centerOf(op.rect);
      setRect(moveRatioRect(op.rect, { x: center.x + p.x - op.origin.x, y: center.y + p.y - op.origin.y }, w, h));
    } else if (op.kind === 'pan') {
      panFromPointer(event, op);
    } else if (op.kind === 'layerMove') {
      op.moved = true;
      const delta = rotatedVector(p.x - op.origin.x, p.y - op.origin.y, -(op.layer.rect.angle || 0));
      revise(op.layer, { dx: Math.round(op.layer.dx + delta.x), dy: Math.round(op.layer.dy + delta.y) });
    } else if (op.kind === 'brush') {
      const local = localPoint(p, op.layer.rect);
      const distance = Math.hypot(local.x - op.last.x, local.y - op.last.y);
      const steps = Math.min(180, Math.ceil(distance / Math.max(1, op.stroke.radius * 0.3)));
      const points = op.stroke.points.slice();
      for (let i = 1; i <= steps; i++) {
        points.push({ x: op.last.x + (local.x - op.last.x) * i / steps, y: op.last.y + (local.y - op.last.y) * i / steps });
      }
      op.stroke = { ...op.stroke, points };
      op.last = local;
      op.draft = { ...op.layer, strokes: [...op.layer.strokes, op.stroke] };
      if (!op.raf) op.raf = requestAnimationFrame(() => { op.raf = 0; if (action.current === op) paintPreview(op.draft); });
    }
  }

  function finish() {
    const op = action.current;
    if (!op) return;
    action.current = null;
    if (op.kind === 'brush') {
      if (op.raf) cancelAnimationFrame(op.raf);
      revise(op.layer, { strokes: op.draft.strokes }, true);
    }
    if (op.kind === 'layerMove' && op.moved) remember(op.layers);
  }

  function makeLayer(result, region, name) {
    return { id: makeId(), rect: region, image: result, name, thumb: thumbnail(result), dx: 0, dy: 0, scale: 1, feather: 8, opacity: 100, visible: true, strokes: [] };
  }

  function readySelection() {
    if (!rect || rect.w < 2 || rect.h < 2) {
      setNotice('请先框选一块至少 2 × 2 px 的区域。');
      return false;
    }
    return true;
  }

  function download(crop) {
    if (!image || (crop && !readySelection())) return;
    const region = crop ? rect : rotationFrame(image, imageAngle);
    const canvas = surface(region.w, region.h);
    compose(canvas, baseVisible ? image : null, layers, region);
    const suffix = crop ? '-裁剪-' + region.w + 'x' + region.h : '-合成';
    savePng(canvas, document.name.replace(/\.[^.]+$/, '') + suffix + '.png')
      .then(() => setNotice(crop ? '裁剪图已导出' : '合成 PNG 已导出'))
      .catch((error) => setNotice(error.message));
  }

  async function downloadProject() {
    if (!image || saving) return;
    setSaving(true);
    try {
      const result = await saveProject(document, projectState);
      if (result === 'completed') {
        initialState.current = projectState;
        setNotice('工程已保存。下次可通过「打开文件」载入 .patch 文件。');
      } else if (result === 'started') {
        setNotice('工程已发送到浏览器下载。可通过「打开文件」载入 .patch 文件。');
      }
    } catch (error) {
      setNotice(error.message || '保存工程失败。');
    } finally {
      setSaving(false);
    }
  }

  function startImport() {
    if (!job && !readySelection()) return;
    importTarget.current = { ...(job?.rect ?? rect) };
    resultInput.current.click();
  }

  async function importResult(file) {
    const target = importTarget.current;
    if (!file || !target) return;
    try {
      const result = await fileImage(file);
      if (!live.current) return;
      setCandidate(makeLayer(result, target, file.name));
      setNotice('结果已放到选区，可确认贴回。');
    } catch (error) { setNotice(error.message); }
  }

  async function waitForTask(task) {
    const controller = new AbortController();
    const { signal } = controller;
    polling.current = controller;
    const started = Date.now();
    let id = task.id;
    let delay = 5000;
    try {
      while (!signal.aborted) {
        try {
          if (!id) {
            const received = await request('/api/tasks/recover', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ providerId: task.providerId }), signal,
            });
            id = received.id;
          }
          const path = '/api/tasks/' + id;
          const state = await request(path, { signal });
          signal.throwIfAborted();
          if (state.done && state.state !== 'success') {
            setJob(null);
            setNotice('Hergem 标记该任务未成功。可在 Hergem 查看详情。');
            return;
          }
          if (state.ready) {
            setNotice('Hergem 已出图，正在取回结果…');
            const result = await fetchImage(path + '/image', { signal });
            signal.throwIfAborted();
            const resultModel = imageModels[state.model] ?? imageModels[task.model];
            setCandidate(makeLayer(result, task.rect, resultModel.label + ' 结果'));
            setJob(null);
            setNotice('模型结果已原位预览');
            return;
          }
          const slow = Date.now() - started >= 360_000;
          delay = slow ? 10_000 : 5000;
          const progress = String(state.progress ?? '').match(/^(\d{1,3})%?$/);
          const status = state.done ? 'Hergem 已完成，正在等待下载地址'
            : (state.state === 'pending' ? '模型排队中' : '模型改图中');
          setNotice(status + (progress && !state.done ? ' ' + progress[1] + '%' : '') + (slow ? '。仍在自动查询。' : ''));
        } catch (error) {
          if (signal.aborted) break;
          if (error.code === 'task_session_lost') id = null;
          else if (error.status >= 400 && error.status < 500 && ![408, 409, 429].includes(error.status)) throw error;
          delay = Math.min(delay * 2, 30_000);
          setNotice('暂未取回结果。' + delay / 1000 + ' 秒后自动重试同一任务。');
        }
        await wait(delay, signal);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      polling.current = null;
      if (live.current && signal.aborted) setNotice('查询已暂停。可继续取回同一任务。');
    }
  }

  async function generate(recovered = job) {
    if (workLock.current || (!recovered && (!modelSupportsRatio || !readySelection()))) return;
    if (desktop && !apiSettings.configured) {
      openApi();
      return;
    }
    if (!recovered && !prompt.trim()) { setNotice('请填写想修改的内容。'); return; }
    workLock.current = true;
    setBusy(true);
    try {
      if (recovered) {
        setJob(recovered);
        setNotice('正在查询 Hergem 任务…');
        await waitForTask(recovered);
        return;
      }
      const picked = { ...rect };
      const source = surface(picked.w, picked.h);
      compose(source, baseVisible ? image : null, layers, picked);
      const crop = await pngBlob(source);
      const files = referenceFiles.filter(Boolean);
      if (crop.size > maxImageBytes) throw new Error('裁剪图超过 10 MB，请缩小选区。');
      if (files.reduce((total, file) => total + file.size, crop.size) > maxImageTotal) {
        throw new Error('裁剪图和参考图合计不能超过 30 MB，请减少参考图或缩小选区。');
      }
      const [cropData, ...references] = await Promise.all([crop, ...files].map(imageDataUrl));
      if (!live.current) return;
      setNotice('正在提交 Hergem 任务…');
      const task = await request('/api/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          requestId: makeId(), model, image: cropData, references, ratio, size: resolution, prompt,
        }),
      });
      if (!live.current) return;
      const frozen = { ...task, rect: picked, model };
      setJob(frozen);
      await waitForTask(frozen);
    } catch (error) {
      setNotice(error.message || '改图未完成。');
      if (live.current && desktop && isActive.current && ['credential_missing', 'credential_rejected'].includes(error.code)) openApi();
    }
    finally { workLock.current = false; setBusy(false); }
  }

  function recoverTask(event) {
    event.preventDefault();
    const providerId = recoveryId.trim();
    if (!/^\d{1,30}$/.test(providerId) || !readySelection()) return;
    void generate({ providerId, rect: { ...rect }, model });
  }

  function applyCandidate() {
    remember();
    setLayers([...layers, candidate]);
    setActiveId(candidate.id);
    setCandidate(null);
    setNotice('已贴回独立图层，可使用羽化或软擦修边。');
  }

  function changeTool(next) {
    setTool(next);
    setHover(null);
  }

  useEffect(() => {
    if (!active) return;
    function keyboard(event) {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || window.document.querySelector('dialog[open]')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        undo();
        return;
      }
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const match = tools.find(([, , key]) => key.toLowerCase() === event.key.toLowerCase());
      if (match) changeTool(match[0]);
      if (event.key === 'Escape') { if (candidate) setCandidate(null); else setRect(null); }
    }
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [active, history, activeId, candidate]);

  const selectionVisible = rect && tool === 'crop';
  const regionStyle = (region) => ({ left: region.x / image.width * 100 + '%', top: region.y / image.height * 100 + '%', width: region.w / image.width * 100 + '%', height: region.h / image.height * 100 + '%', transform: 'rotate(' + (region.angle || 0) + 'deg)' });
  const resetZoom = () => setCamera(initialCamera);
  const changeZoom = (factor) => setCamera((previous) => ({ ...previous, zoom: clamp(previous.zoom * factor, 0.25, 6) }));
  const setLayerValue = (key, value) => revise(activeLayer, { [key]: value });

  return <div className="app" hidden={!active} id={document ? 'workspace-' + document.id : undefined}
    role={document ? 'tabpanel' : undefined} aria-labelledby={document ? 'tab-' + document.id : undefined}>
    <header className="topbar">
      <div className="brand"><span className="mark"><Icon name="crop" size={27} /></span><strong>PATCH</strong><span className="brand-caption">局部改图工作台</span></div>
      <div className="filename" title={document?.name}>{document?.name ?? '未打开图片'}</div>
      <div className="top-actions">
        {desktop && <Button icon="sliders" className="api-button" title="Hergem API 设置" aria-label="API 设置" onClick={openApi}><span>API 设置</span></Button>}
        <Button icon="folder" title="打开图片或 .patch 工程" onClick={openFiles}>打开文件</Button>
        <Button icon="save" title="保存可继续编辑的 .patch 工程" disabled={!image || saving} onClick={downloadProject}>{saving ? '正在保存…' : '保存工程'}</Button>
        <Button icon="download" className="primary" disabled={!image} onClick={() => download(false)}>导出 PNG</Button></div>
    </header>
    {active && tabs}

    <div className="editor">
      <nav className="rail" aria-label="画布工具">
        {tools.map(([name, label, shortcut]) => <button type="button" key={name} className="tool" title={label + ' (' + shortcut + ')'} aria-pressed={tool === name} onClick={() => changeTool(name)}>
          <Icon name={name} size={22} /><span>{label}</span>
        </button>)}
        <button type="button" className="tool undo" title="撤销图层编辑 (Ctrl+Z)" disabled={!history.length} onClick={undo}><Icon name="undo" size={21} /><span>撤销</span></button>
      </nav>

      <main className="viewport" ref={view} aria-label="合成画布" data-panning={middlePanning}
        onPointerDownCapture={startMiddlePan} onPointerMoveCapture={moveMiddlePan} onPointerUpCapture={stopMiddlePan}
        onPointerCancelCapture={stopMiddlePan} onLostPointerCapture={stopMiddlePan}
        onAuxClick={(event) => { if (event.button === 1) event.preventDefault(); }}
        onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void importFiles(event.dataTransfer.files); }}>
        {image && <div className="canvas-shortcuts" aria-label="画布快捷键">
          <div><kbd>中键拖动</kbd><span>平移</span></div>
          <div><kbd>Ctrl + 滚轮</kbd><span>缩放</span></div>
        </div>}
        {image ? <div className="stage" style={{ width: stageW, height: stageH, marginLeft: camera.x, marginTop: camera.y, transform: 'rotate(' + imageAngle + 'deg)' }}
          data-tool={tool} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} onPointerLeave={() => setHover(null)}>
          <canvas ref={preview} aria-label="图片画布" width={Math.round(image.width * displaySize)} height={Math.round(image.height * displaySize)} />
          {selectionVisible && <div className="selection" style={regionStyle(rect)} data-selection="true">
            <span className="selection-size" style={{ transform: 'rotate(' + -((rect.angle || 0) + imageAngle) + 'deg)' }}>{rect.w} × {rect.h} px · {rect.angle || 0}°</span>
            {['tl', 'tr', 'bl', 'br'].map((corner) => <i key={corner} data-corner={corner} className={'handle ' + corner} />)}
            <i className="rotation-handle" data-rotate="true" title="拖动旋转选区" />
          </div>}
          {candidate && <div className="preview-bounds" style={regionStyle(candidate.rect)} />}
          {hover && (tool === 'eraser' || tool === 'brush') && <div className="brush-cursor" style={{
            left: hover.x / image.width * 100 + '%', top: hover.y / image.height * 100 + '%', width: brush.radius * fit * zoom, height: brush.radius * fit * zoom,
          }} />}
        </div> : <Button icon="folder" title="打开图片或 .patch 工程" onClick={openFiles}>打开文件</Button>}
        {candidate && <div className="candidate-actions"><span>结果预览</span><Button onClick={() => { setCandidate(null); setNotice('已取消预览'); }} icon="x">取消</Button>
          <Button className="primary" icon="check" onClick={applyCandidate}>确认贴回</Button></div>}
        <div className="zoom" role="group" aria-label="画布缩放与旋转">
          <Button icon="minus" title="缩小" aria-label="缩小" onClick={() => changeZoom(1 / 1.25)} />
          <Button title="适应画布" onClick={resetZoom}>{Math.round(fit * zoom * 100)}%</Button>
          <Button icon="plus" title="放大" aria-label="放大" onClick={() => changeZoom(1.25)} />
          <Button icon="fit" title="适应画布" aria-label="适应画布" onClick={resetZoom} />
          {image && <details className="canvas-rotation" onKeyDown={(event) => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return;
            event.stopPropagation();
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary').focus();
          }}>
            <summary className="button" aria-label={'整图旋转，' + imageAngle + ' 度'} title="整图旋转">
              <Icon name="rotate" size={16} /><span className="canvas-rotation-label">整图旋转</span><span>{imageAngle}°</span>
            </summary>
            <div className="canvas-rotation-panel">
              <AngleControl label="整图旋转" angle={imageAngle} onChange={(value) => setImageAngle(Math.round(value * 10) / 10)} />
            </div>
          </details>}
        </div>
        <div className="canvas-status"><span>{image ? '图像尺寸 · ' + image.width + ' × ' + image.height + ' px' : '等待打开图片'}</span><span>{rect ? '选区 · ' + rect.w + ' × ' + rect.h + ' px' : '拖动画布创建选区'}</span></div>
      </main>

      <aside className="inspector" aria-label="选区、模型与图层">
        <section>
          <h2>选区 <small>{rect ? 'X ' + rect.x + ' / Y ' + rect.y : ''}</small></h2>
          <div className="ratio-options"><label htmlFor={ratioId}>锁定比例</label>
            <select id={ratioId} value={ratio} disabled={!image} onChange={(event) => setRatioSelection(event.target.value)}>
              {ratios.map((value) => <option key={value}>{value}</option>)}
            </select>
          </div>
          {image && <AngleControl label="选区旋转" angle={angle} onChange={updateAngle} />}
        </section>

        <section>
          <h2>模型改图</h2>
          <label className="model-row"><span>模型</span><select value={model} disabled={busy || !!job} onChange={(event) => {
            const next = event.target.value;
            setModel(next);
            if (!imageModels[next].sizes.includes(resolution)) setResolution(defaultSize);
          }}>
            {Object.entries(imageModels).map(([id, { label }]) => <option value={id} key={id}>{label}</option>)}
          </select></label>
          <label className="model-row model-config"><span>分辨率</span><select value={resolution} onChange={(event) => setResolution(event.target.value)}>
            {selectedModel.sizes.map((size) => <option key={size}>{size}</option>)}
          </select></label>
          <ReferenceImages files={referenceFiles} setFiles={setReferenceFiles} disabled={busy} />
          <div className="prompt">
            <div className="asset-heading"><label htmlFor={promptId}>提示词</label><Button className="asset-open" onClick={() => setLibraryOpen(true)}>提示词资产库</Button></div>
            <textarea id={promptId} maxLength={500} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="例如：将台灯改为奶油白色，保留光影与材质。" />
            <small>{prompt.length} / 500</small>
          </div>
          <div className="provider-note">提交后会把裁剪图、已添加的参考图和提示词发送到 Hergem，按服务商规则计费。</div>
          {!modelSupportsRatio && <div className="provider-note" role="status">{selectedModel.label} 不支持 {ratio}。请调整锁定比例或切换模型。</div>}
          <Button className="primary generate" icon="spark" disabled={busy ? !job : !!candidate || (!job && (!rect || !modelSupportsRatio))}
            onClick={() => busy ? polling.current?.abort() : void generate(job && { ...job, id: null })}>{busy ? (job ? '暂停查询' : '提交中…') : job ? '继续查询' : '生成预览'}</Button>
          <div className="manual">
            <Button icon="crop" disabled={!rect} onClick={() => download(true)}>导出裁剪</Button>
            <Button icon="upload" disabled={(!rect && !job) || !!candidate || busy} onClick={startImport}>导入结果</Button>
          </div>
          {(notice || job) && <div className="notice" role="status">{notice}{job && <span>任务编号 {job.providerId}</span>}</div>}
          {!busy && job && <Button className="task-clear" onClick={() => { setJob(null); setNotice('已移除此任务的本地查询。'); }}>结束跟踪</Button>}
          {!busy && !job && !candidate && <details className="task-recovery">
            <summary>按 Hergem 任务编号取回</summary>
            <form onSubmit={recoverTask}>
              <input aria-label="Hergem 任务编号" placeholder="任务编号" inputMode="numeric" pattern="[0-9]{1,30}" maxLength={30}
                required value={recoveryId} onChange={(event) => setRecoveryId(event.target.value)} />
              <button type="submit" className="button">取回结果</button>
            </form>
            <small>请先框选原来生成时的区域。</small>
          </details>}
        </section>

        <section className="layer-section">
          <h2>图层 <small>{image ? layers.length + 1 : 0}</small></h2>
          {layers.slice().reverse().map((layer) => <div key={layer.id} className={'result-layer' + (activeId === layer.id ? ' selected' : '')} role="group" aria-label={layer.name}>
            <div className="layer">
              <Button icon={layer.visible ? 'eye' : 'eyeOff'} title={layer.visible ? '隐藏图层' : '显示图层'} aria-label={layer.visible ? '隐藏图层' : '显示图层'} onClick={() => revise(layer, { visible: !layer.visible }, true)} />
              <button type="button" className="layer-name" aria-pressed={activeId === layer.id} onClick={() => setActiveId(layer.id)}><img src={layer.thumb} alt="" /><span>{layer.name}<small>{layer.rect.w} × {layer.rect.h} px</small></span></button>
              <Button icon="trash" title="移除图层" aria-label="移除图层" onClick={() => { remember(); setLayers(layers.filter((item) => item.id !== layer.id)); if (activeId === layer.id) setActiveId(null); }} />
            </div>
            <Slider label="透明度" ariaLabel={'图层透明度 ' + layer.name} min={0} max={100} value={layer.opacity} unit="%"
              onEdit={() => remember()} onChange={(value) => revise(layer, { opacity: value })} />
          </div>)}
          {image && <div className="layer original">
            <Button icon={baseVisible ? 'eye' : 'eyeOff'} title={baseVisible ? '隐藏底图' : '显示底图'} aria-label={baseVisible ? '隐藏底图' : '显示底图'} onClick={() => { remember(); setBaseVisible(!baseVisible); }} />
            <button className="layer-name" type="button" onClick={() => setActiveId(null)}><img src={document.thumb} alt="" /><span>底图{!baseVisible && <small>已隐藏</small>}</span></button>
          </div>}
          {activeLayer && <div className="adjustments">
            <Slider label="边缘羽化" min={0} max={Math.max(24, Math.min(160, Math.floor(Math.min(activeLayer.rect.w, activeLayer.rect.h) / 2)))} value={activeLayer.feather} unit=" px" onEdit={() => remember()} onChange={(v) => setLayerValue('feather', v)} />
            <Slider label="内容缩放" min={60} max={180} value={Math.round(activeLayer.scale * 100)} unit="%" onEdit={() => remember()} onChange={(v) => setLayerValue('scale', v / 100)} />
            {tool === 'move' && <div className="move-hint">拖动选中图层调整内容 · Shift + 拖动平移画布</div>}
            {(tool === 'eraser' || tool === 'brush') && <>
              <div className="brush-title"><Icon name="sliders" />笔刷设置</div>
              <Slider label="直径" min={4} max={260} value={brush.radius} unit=" px" onChange={(v) => setBrush({ ...brush, radius: v })} />
              <Slider label="硬度" min={0} max={98} value={brush.hardness} unit="%" onChange={(v) => setBrush({ ...brush, hardness: v })} />
              <Slider label="力度" min={5} max={100} value={brush.strength} unit="%" onChange={(v) => setBrush({ ...brush, strength: v })} />
            </>}
          </div>}
        </section>
      </aside>
    </div>
    <input hidden type="file" accept="image/*" ref={resultInput} onChange={(event) => { void importResult(event.target.files[0]); event.target.value = ''; }} />
    {libraryOpen && <PromptLibrary prompt={prompt} desktop={desktop} request={request} close={() => setLibraryOpen(false)}
      onApply={(text) => { setPrompt(text); setLibraryOpen(false); }} />}
  </div>;
}

function createDocument(image, name, sample = false) {
  if (image.width * image.height > 40_000_000 || Math.max(image.width, image.height) > 12_000) {
    throw new Error('图片尺寸过大，单边最多 12000 px，合计最多 4000 万像素。');
  }
  return { image, name, sample, thumb: thumbnail(image), id: makeId() };
}

function Workspace() {
  const [workspace, setWorkspace] = useState({ documents: [], activeId: null });
  const [flags, setFlags] = useState({});
  const [notice, setNotice] = useState('');
  const [apiSettings, setApiSettings] = useState({});
  const [apiOpen, setApiOpen] = useState(false);
  const input = useRef(null);
  const desktop = window.patchDesktop === true;
  const { documents, activeId } = workspace;

  useEffect(() => {
    fetchImage('/sample.png').then((image) => {
      const sample = createDocument(image, sampleName, true);
      setWorkspace((state) => state.documents.length ? state : { documents: [sample], activeId: sample.id });
    }).catch((error) => setNotice(error.message));
    if (desktop) request('/api/settings').then((settings) => {
      setApiSettings(settings);
      if (!settings.configured) setApiOpen(true);
    }).catch((error) => setNotice(error.message));
  }, [desktop]);

  const report = useCallback((id, state) => {
    setFlags((current) => {
      const old = current[id];
      return old?.busy === state.busy && old.dirty === state.dirty && old.pending === state.pending && old.saving === state.saving
        ? current : { ...current, [id]: state };
    });
  }, []);

  async function importFiles(files) {
    const picked = Array.from(files);
    if (!picked.length) return;
    setNotice('');
    const results = await Promise.allSettled(picked.map(async (file) => {
      if (!file.name.toLowerCase().endsWith(projectExtension)) return createDocument(await fileImage(file), file.name);
      const { image, name, state } = await openProject(file);
      return { ...createDocument(image, name), project: state, projectName: file.name };
    }));
    const added = results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
    if (added.length) setWorkspace((state) => ({ documents: [...state.documents, ...added], activeId: added.at(-1).id }));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) setNotice(failed.reason.message);
  }

  function closeDocument(id) {
    const state = flags[id];
    if (state?.saving) { setNotice('工程正在导出，请稍后关闭标签页。'); return; }
    if (state?.busy || state?.pending) {
      if (!window.confirm('此标签页有正在处理的任务。关闭后可在 Hergem 任务历史中查询。关闭标签页？')) return;
    } else if (state?.dirty && !window.confirm('请确认已保存需要保留的编辑。关闭标签页？')) return;
    setWorkspace((current) => {
      const index = current.documents.findIndex((item) => item.id === id);
      const remaining = current.documents.filter((item) => item.id !== id);
      return { documents: remaining, activeId: current.activeId === id ? remaining[Math.min(index, remaining.length - 1)]?.id ?? null : current.activeId };
    });
    setFlags(({ [id]: unused, ...remaining }) => remaining);
  }

  const tabs = <div className="document-tabs" role="tablist" aria-label="图片工作页">
    {documents.map((item) => <div key={item.id} className={'document-tab' + (item.id === activeId ? ' active' : '')}>
      <button type="button" role="tab" id={'tab-' + item.id} aria-selected={item.id === activeId}
        aria-controls={'workspace-' + item.id} title={item.name}
        onClick={() => {
          setWorkspace((current) => ({ ...current, activeId: item.id }));
          requestAnimationFrame(() => window.document.getElementById('tab-' + item.id)?.focus());
        }}>
        <span>{item.name}</span>{flags[item.id]?.busy && <small>处理中</small>}
      </button>
      <button type="button" className="tab-close" aria-label={'关闭 ' + item.name} onClick={() => closeDocument(item.id)}><Icon name="x" size={13} /></button>
    </div>)}
  </div>;

  return <>
    {(documents.length ? documents : [null]).map((document) => <Editor key={document?.id ?? 'empty'} document={document}
      active={!document || document.id === activeId} tabs={tabs} desktop={desktop} apiSettings={apiSettings}
      openFiles={() => input.current.click()} importFiles={importFiles} openApi={() => setApiOpen(true)} report={report} />)}
    <input hidden type="file" accept={'image/*,' + projectExtension} multiple ref={input} onChange={(event) => {
      void importFiles(event.target.files);
      event.target.value = '';
    }} />
    {notice && <div className="workspace-notice" role="status">{notice}<Button icon="x" aria-label="关闭提示" onClick={() => setNotice('')} /></div>}
    {apiOpen && <CredentialsDialog settings={apiSettings} request={request} close={() => setApiOpen(false)} onChange={(next) => {
      setApiSettings(next);
      setApiOpen(false);
      const balance = next.balance == null ? '' : ' · 余额 ' + next.balance + (next.currency ? ' ' + next.currency : '');
      setNotice(next.configured ? next.warning || 'Hergem 已连接' + balance : '已移除 Hergem API Key');
    }} />}
  </>;
}

createRoot(window.document.getElementById('root')).render(<Workspace />);
