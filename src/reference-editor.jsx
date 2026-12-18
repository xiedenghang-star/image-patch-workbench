import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fileImage, pngBlob, surface } from './imaging';
import { Icon } from './icons';

function makeStamp(color, size, softness) {
  const stamp = surface(size, size);
  const ctx = stamp.getContext('2d');
  const radius = size / 2;
  if (softness > 0) {
    const fade = ctx.createRadialGradient(radius, radius, radius * (1 - softness / 100), radius, radius, radius);
    fade.addColorStop(0, color);
    fade.addColorStop(1, color + '00');
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, size, size);
  } else {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(radius, radius, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  return stamp;
}

export function ReferenceEditor({ file, label, save, close }) {
  const dialog = useRef(null);
  const canvas = useRef(null);
  const currentStroke = useRef(null);
  const [image, setImage] = useState(null);
  const [strokes, setStrokes] = useState([]);
  const [color, setColor] = useState('#e94149');
  const [size, setSize] = useState(32);
  const [softness, setSoftness] = useState(35);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    dialog.current.showModal();
    let live = true;
    fileImage(file).then((loaded) => {
      if (!live) return;
      if (loaded.width * loaded.height > 40_000_000 || Math.max(loaded.width, loaded.height) > 12_000) {
        setError('图片尺寸过大，无法打开画笔编辑。');
      } else setImage(loaded);
    }).catch((failure) => { if (live) setError(failure.message); });
    return () => { live = false; };
  }, [file]);

  function drawStamp(stroke, point) {
    const radius = stroke.stamp.width / 2;
    canvas.current.getContext('2d').drawImage(stroke.stamp, point.x - radius, point.y - radius);
  }

  useLayoutEffect(() => {
    if (!image) return;
    const ctx = canvas.current.getContext('2d');
    ctx.clearRect(0, 0, image.width, image.height);
    ctx.drawImage(image, 0, 0);
    for (const stroke of strokes) for (const point of stroke.points) drawStamp(stroke, point);
  }, [image, strokes]);

  function getPoint(event) {
    const box = canvas.current.getBoundingClientRect();
    return { x: (event.clientX - box.left) * image.width / box.width, y: (event.clientY - box.top) * image.height / box.height };
  }

  function start(event) {
    if (event.button !== 0 || saving || currentStroke.current) return;
    const point = getPoint(event);
    const stroke = { stamp: makeStamp(color, size, softness), points: [point], pointer: event.pointerId };
    currentStroke.current = stroke;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawStamp(stroke, point);
  }

  function move(event) {
    const stroke = currentStroke.current;
    if (!stroke || stroke.pointer !== event.pointerId) return;
    const last = stroke.points.at(-1);
    const point = getPoint(event);
    const distance = Math.hypot(point.x - last.x, point.y - last.y);
    const steps = Math.min(400, Math.ceil(distance / Math.max(1, size / 5)));
    for (let index = 1; index <= steps; index++) {
      const x = last.x + (point.x - last.x) * index / steps;
      const y = last.y + (point.y - last.y) * index / steps;
      stroke.points.push({ x, y });
      drawStamp(stroke, { x, y });
    }
  }

  function finish(event) {
    const stroke = currentStroke.current;
    if (!stroke || stroke.pointer !== event.pointerId) return;
    currentStroke.current = null;
    setStrokes((list) => [...list, stroke]);
  }

  async function commit() {
    setSaving(true);
    setError('');
    try {
      const blob = await pngBlob(canvas.current);
      const name = file.name.replace(/\.[^.]+$/, '') + '-涂抹.png';
      const failure = save(new File([blob], name, { type: 'image/png' }));
      if (failure) setError(failure);
    } catch (failure) { setError(failure.message); }
    finally { setSaving(false); }
  }

  return <dialog className="credentials reference-editor" ref={dialog} aria-label={'编辑' + label}
    onCancel={(event) => { event.preventDefault(); if (!saving) close(); }}>
    <div className="credentials-heading"><h2>编辑{label}</h2>
      <button type="button" className="button credentials-close" aria-label="关闭参考图编辑" disabled={saving} onClick={close}><Icon name="x" /></button>
    </div>
    <div className="reference-editor-tools">
      <label>颜色<input aria-label="画笔颜色" type="color" value={color} onChange={(event) => setColor(event.target.value)} /></label>
      <label>粗细 <output>{size} px</output><input aria-label="画笔粗细" type="range" min="1" max="240" value={size} onChange={(event) => setSize(+event.target.value)} /></label>
      <label>柔和度 <output>{softness}%</output><input aria-label="画笔柔和度" type="range" min="0" max="100" value={softness} onChange={(event) => setSoftness(+event.target.value)} /></label>
    </div>
    {image && <div className="reference-editor-stage">
      <canvas ref={canvas} aria-label="参考图涂抹画布" width={image.width} height={image.height}
        onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
    </div>}
    {error && <div className="credential-error" role="alert">{error}</div>}
    <div className="asset-save-actions reference-editor-actions">
      <button type="button" className="button" disabled={!strokes.length || saving} onClick={() => setStrokes((list) => list.slice(0, -1))}>撤销一笔</button>
      <button type="button" className="button" disabled={saving} onClick={close}>取消</button>
      <button type="button" className="button primary" disabled={!strokes.length || saving} onClick={commit}>保存涂抹</button>
    </div>
  </dialog>;
}
