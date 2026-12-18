import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { ReferenceEditor } from './reference-editor';

const promptStorage = 'patch.prompt-library';
const promptLibraryUrl = '/api/prompt-library?version=2';
const starterTemplates = [
  { id: 'd182f1c7-2738-4667-90f2-d75a16ae3c8d', name: '按参考图换装', text: '将裁剪图中人物的衣服替换为第 1 张参考图里的款式。保持人物的姿势、表情、身形和拍摄角度，服装的褶皱和阴影与原有光线一致。' },
  { id: '14179a7b-ae89-4fb8-99bb-618f635bb671', name: '移除多余物体', text: '去掉选区中的多余物体，并补齐它遮挡的背景。让补出的纹理、透视、光线和阴影与周围一致，保留人物和其他物体的位置。' },
  { id: '95754b44-e03f-4a76-ac5f-6c4da02134da', name: '清除文字和图标', text: '清除选区中物体表面的文字和图标，补回底下的材质纹理。保留物体原有轮廓、颜色、反光、压纹和阴影。' },
  { id: '1ba58dd7-6dbe-4506-9005-1f619272f518', name: '按参考图换色', text: '将选区主体的颜色调整为第 1 张参考图的主色。保留原有材质、纹理、轮廓、高光和阴影，避免颜色溢到背景。' },
  { id: 'b9c38f4a-a154-42bd-915e-f1d606f2ea86', name: '修复局部瑕疵', text: '修复选区里明显的破损、划痕或不自然的接缝，延续周围的轮廓和纹理。保持视角、光线和细节密度一致。' },
];
export const maxImageBytes = 10 * 1024 * 1024;
export const maxImageTotal = 30 * 1024 * 1024;
export const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function ReferenceSlot({ file, index, onChange, onEdit, disabled }) {
  const input = useRef(null);
  const [preview, setPreview] = useState(null);
  const [dragging, setDragging] = useState(false);
  const label = '参考图 ' + (index + 1);

  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return <div className={'reference-slot' + (dragging ? ' dragging' : '')}
    onDragOver={(event) => {
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
      if (!disabled) setDragging(true);
    }}
    onDragLeave={() => setDragging(false)}
    onDrop={(event) => {
      event.preventDefault();
      event.stopPropagation();
      setDragging(false);
      if (!disabled && event.dataTransfer.files[0]) onChange(index, event.dataTransfer.files[0]);
    }}>
    <button type="button" className="reference-pick" aria-label={file ? '替换' + label : '选择' + label}
      title={file?.name ?? label + ' · 点击选择或拖入'} disabled={disabled} onClick={() => input.current.click()}>
      {file && preview ? <img src={preview} alt={file.name} /> : <><Icon name="plus" size={16} /><span>{index + 1}</span></>}
    </button>
    {file && <button type="button" className="reference-remove" aria-label={'移除' + label} disabled={disabled}
      onClick={() => onChange(index, null)}><Icon name="x" size={13} /></button>}
    {file && <button type="button" className="reference-edit" aria-label={'编辑' + label} disabled={disabled}
      onClick={() => onEdit(index)}><Icon name="brush" size={13} />编辑</button>}
    <input hidden ref={input} type="file" accept={imageTypes.join(',')} onChange={(event) => {
      if (event.target.files[0]) onChange(index, event.target.files[0]);
      event.target.value = '';
    }} />
  </div>;
}

export function ReferenceImages({ files, setFiles, disabled }) {
  const [error, setError] = useState('');
  const [editIndex, setEditIndex] = useState(null);
  function validate(index, file) {
    if (file && (!imageTypes.includes(file.type) || file.size > maxImageBytes || file.size === 0)) {
      return '参考图需为 10 MB 以内的 PNG、JPEG、WebP 或 GIF。';
    }
    if (files.with(index, file).reduce((total, entry) => total + (entry?.size ?? 0), 0) > maxImageTotal) {
      return '裁剪图和参考图合计不能超过 30 MB。';
    }
    return '';
  }
  function pick(index, file) {
    const failure = validate(index, file);
    setError(failure);
    if (!failure) setFiles(files.with(index, file));
  }

  return <div className="reference-control">
    <div className="asset-heading"><span>参考图</span><small>{files.filter(Boolean).length} / 4</small></div>
    <div className="reference-grid">{files.map((file, index) =>
      <ReferenceSlot key={index} file={file} index={index} onChange={pick} onEdit={setEditIndex} disabled={disabled} />
    )}</div>
    {error ? <small className="asset-error" role="alert">{error}</small> : <small className="asset-hint">点击选择或拖入图片</small>}
    {editIndex !== null && files[editIndex] && <ReferenceEditor file={files[editIndex]} label={'参考图 ' + (editIndex + 1)}
      close={() => setEditIndex(null)} save={(file) => {
        const failure = validate(editIndex, file);
        if (failure) return failure;
        setFiles(files.with(editIndex, file));
        setError('');
        setEditIndex(null);
      }} />}
  </div>;
}

export function PromptLibrary({ prompt, desktop, request, onApply, close }) {
  const box = useRef(null);
  const [items, setItems] = useState(null);
  const [draft, setDraft] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 6;
  const pageCount = Math.max(1, Math.ceil((items?.length ?? 0) / pageSize));
  const shownPage = Math.min(page, pageCount);

  useEffect(() => {
    box.current.showModal();
    async function load() {
      try {
        const stored = desktop ? await request(promptLibraryUrl) : JSON.parse(localStorage.getItem(promptStorage) || '[]');
        const entries = Array.isArray(stored) ? stored : stored?.entries;
        if (!Array.isArray(entries)) throw new Error();
        setItems(stored.initialized ? entries : [
          ...entries,
          ...starterTemplates.filter((template) => !entries.some((entry) => entry.id === template.id)),
        ]);
      } catch {
        setError('无法读取提示词资产库。');
      }
    }
    void load();
  }, [desktop, request]);

  async function save(next) {
    setPending(true);
    setError('');
    try {
      if (desktop) await request(promptLibraryUrl, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next),
      });
      else localStorage.setItem(promptStorage, JSON.stringify({ entries: next, initialized: true }));
      setItems(next);
      setPage((value) => Math.min(value, Math.max(1, Math.ceil(next.length / pageSize))));
      return true;
    } catch (problem) {
      setError(desktop ? problem.message : '浏览器无法保存提示词。');
      return false;
    } finally {
      setPending(false);
    }
  }

  async function saveDraft(event) {
    event.preventDefault();
    if (!items || pending || !draft.name.trim() || !draft.text.trim()) return;
    if (!draft.id && items.length >= 205) { setError('最多可保存 205 条模板。'); return; }
    const updated = { id: draft.id || crypto.randomUUID(), name: draft.name.trim(), text: draft.text };
    const next = draft.id ? items.map((item) => item.id === draft.id ? updated : item) : [updated, ...items];
    if (await save(next)) {
      if (!draft.id) setPage(1);
      setDraft(null);
    }
  }

  return <dialog className="credentials prompt-library" ref={box} aria-labelledby="prompt-library-title"
    onCancel={(event) => { event.preventDefault(); if (!pending) close(); }}>
    <div className="credentials-heading">
      <h2 id="prompt-library-title">提示词资产库</h2>
      <button className="button credentials-close" type="button" aria-label="关闭提示词资产库" disabled={pending} onClick={close}><Icon name="x" /></button>
    </div>
    <div className="asset-heading asset-library-toolbar">
      <span>点击「应用」替换提示词框中的内容。</span>
      <button type="button" className="button" disabled={pending || !items || !!draft}
        onClick={() => setDraft({ name: '', text: prompt })}><Icon name="plus" size={15} />添加模板</button>
    </div>
    {draft && <form className="asset-save" onSubmit={saveDraft}>
      <label className="credentials-field">模板名称
        <input type="text" autoFocus value={draft.name} maxLength={60} disabled={pending} placeholder="例如 去除包装印字"
          onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      </label>
      <label className="credentials-field">模板内容
        <textarea value={draft.text} maxLength={500} disabled={pending} placeholder="输入常用的改图要求"
          onChange={(event) => setDraft({ ...draft, text: event.target.value })} />
      </label>
      <div className="asset-save-actions">
        <button type="button" className="button" disabled={pending} onClick={() => setDraft(null)}>取消</button>
        <button type="submit" className="button primary" disabled={pending || !draft.name.trim() || !draft.text.trim()}>{draft.id ? '保存修改' : '保存模板'}</button>
      </div>
    </form>}
    {error && <div className="credential-error" role="alert">{error}</div>}
    {items?.length === 0 && <div className="asset-empty">暂无已保存的提示词。</div>}
    {items?.length > 0 && <ul className="asset-list">
      {items.slice((shownPage - 1) * pageSize, shownPage * pageSize).map((item) => <li key={item.id}>
        <div><strong>{item.name}</strong><span title={item.text}>{item.text}</span></div>
        <button type="button" className="button asset-apply" disabled={pending} onClick={() => onApply(item.text)}>应用</button>
        <button type="button" className="button" disabled={pending || !!draft} aria-label={'修改 ' + item.name} onClick={() => setDraft({ ...item })}>修改</button>
        <button type="button" className="button" disabled={pending || !!draft} title="删除模板" aria-label={'删除 ' + item.name}
          onClick={() => void save(items.filter((entry) => entry.id !== item.id))}><Icon name="trash" size={15} /></button>
      </li>)}
    </ul>}
    {pageCount > 1 && <nav className="asset-pagination" aria-label="提示词模板分页">
      <button type="button" className="button" disabled={shownPage === 1 || pending || !!draft} onClick={() => setPage(shownPage - 1)}>上一页</button>
      <span aria-live="polite">第 {shownPage} / {pageCount} 页</span>
      <button type="button" className="button" disabled={shownPage === pageCount || pending || !!draft} onClick={() => setPage(shownPage + 1)}>下一页</button>
    </nav>}
  </dialog>;
}
