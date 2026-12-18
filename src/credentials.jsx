import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';

export function CredentialsDialog({ settings, request, close, onChange }) {
  const box = useRef(null);
  const [key, setKey] = useState('');
  const [remember, setRemember] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    box.current?.showModal();
  }, []);

  async function connect(event) {
    event.preventDefault();
    if (pending || !key.trim()) return;
    setPending(true);
    setError('');
    try {
      const next = await request('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: key.trim(), remember }),
      });
      setKey('');
      onChange(next);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setPending(false);
    }
  }

  async function disconnect() {
    setPending(true);
    setError('');
    try {
      const next = await request('/api/settings', { method: 'DELETE' });
      setKey('');
      onChange(next);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setPending(false);
    }
  }

  return <dialog ref={box} className="credentials" aria-labelledby="credentials-title"
    onCancel={(event) => { event.preventDefault(); if (!pending) close(); }}>
    <div className="credentials-heading">
      <span className="mark"><Icon name="sliders" size={22} /></span>
      <h2 id="credentials-title">Hergem API 设置</h2>
      <button className="button credentials-close" type="button" aria-label="关闭 API 设置" disabled={pending} onClick={close}><Icon name="x" /></button>
    </div>
    <p>输入你自己的 Hergem API Key。连接检查会验证密钥和账户状态。</p>
    {settings.configured && <div className="credential-state">已连接{settings.remembered ? ' · 已在此设备保存' : ' · 本次运行有效'}</div>}
    {settings.warning && <div className="credential-info">{settings.warning}</div>}
    <form onSubmit={connect} autoComplete="off">
      <label className="credentials-field">API Key
        <input type="password" value={key} placeholder={settings.configured ? '输入新密钥以替换' : '粘贴 Hergem API Key'}
          autoFocus autoComplete="off" spellCheck={false} maxLength={256} disabled={pending} onChange={(event) => setKey(event.target.value)} />
      </label>
      <label className="check"><input type="checkbox" checked={remember} disabled={pending} onChange={(event) => setRemember(event.target.checked)} />在此设备记住密钥</label>
      {error && <div className="credential-error" role="alert">{error}</div>}
      <div className="credentials-actions">
        {settings.configured && <button type="button" className="button" disabled={pending} onClick={disconnect}>移除密钥</button>}
        {!settings.configured && <button type="button" className="button" disabled={pending} onClick={close}>稍后设置</button>}
        <button type="submit" className="button primary" disabled={pending || !key.trim()}>{pending ? '处理中…' : '验证并连接'}</button>
      </div>
    </form>
  </dialog>;
}
