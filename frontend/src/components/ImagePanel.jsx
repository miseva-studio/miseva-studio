import React, { useEffect, useMemo, useState } from 'react'
import { post, del } from '../api.js'
import { uiConfirm } from '../ui.js'
import { PRESETS } from './ProviderManager.jsx'

const IMAGE_PRESETS = PRESETS.filter(p => (p.kind || 'llm') === 'image')
const IMG_MODEL_RE = /(image|imagen|flux|seedream|qwen-image|dall|kolors|nano-banana|z-image|gpt-image|gemini.*image)/i

const rowsOf = (providers) => {
  const out = []
  for (const p of IMAGE_PRESETS) {
    const saved = (providers || []).find(x => (x.kind || 'llm') === 'image' && (((p.base_url && !p.base_url.includes('{')) && x.base_url === p.base_url) || (!String(p.key).startsWith('custom') && x.name === p.name)))
    out.push({ key: p.key, name: p.name, base_url: p.base_url || '', model: p.model || '', models: p.models || [], hint: p.hint || '', saved })
  }
  for (const p of (providers || [])) {
    if ((p.kind || 'llm') !== 'image') continue
    if (IMAGE_PRESETS.some(x => (((x.base_url && !x.base_url.includes('{')) && p.base_url === x.base_url) || (!String(x.key).startsWith('custom') && p.name === x.name)))) continue
    out.push({ key: 'saved-' + p.id, name: p.name, base_url: p.base_url || '', model: (p.models || [])[0] || '', models: p.models || [], hint: '', saved: p })
  }
  return out
}

/* // 04 图片生成与编辑：可选接口列表（本机工作流 + 热门图片 API）+ 右侧详情配置 */
export default function ImagePanel(P) {
  const { activeImg, comfy, comfyOn, loadSys, msg, providers, saveSetting, setComfy, sys, settings, reloadProviders, reloadSettings, setMsg, wfs } = P
  const [ifKey, setIfKey] = useState('local')
  const [form, setForm] = useState({ id: '', name: '', base_url: '', api_key: '', model: '', models: [] })
  const [fetched, setFetched] = useState([])
  const [busy, setBusy] = useState('')
  const [amsg, setAmsg] = useState('')
  const [pendingSel, setPendingSel] = useState('')
  const cm = comfy || {}
  const rows = useMemo(() => rowsOf(providers), [providers])
  useEffect(() => {
    if (!pendingSel) return
    const row = rows.find(r => r.saved && r.saved.id === pendingSel)
    if (row) { setIfKey(row.key); setPendingSel('') }
  }, [rows, pendingSel])
  const curRow = rows.find(r => r.key === ifKey) || rows.find(r => r.saved && r.saved.id === form.id) || null
  const iWfs = useMemo(() => (wfs || []).filter(w => w.use === 'image'), [wfs])
  const okWfs = iWfs.filter(w => w.runnable).length
  const activeImgV = activeImg || (settings && settings.active_image) || {}
  const activeProv = (providers || []).find(p => p.id === activeImgV.provider_id)

  const pickRow = (row) => {
    setIfKey(row.key); setAmsg(''); setFetched([])
    const p = row.saved
    if (p) setForm({ id: p.id, name: p.name || row.name || '', base_url: p.base_url || '', api_key: '', model: (p.models || [])[0] || row.model || '', models: p.models || row.models || [] })
    else setForm({ id: '', name: row.name || '', base_url: row.base_url || '', api_key: '', model: row.model || '', models: row.models || [] })
  }

  const saveApi = async (makeActive) => {
    if (busy) return
    if (!form.base_url) { setAmsg('请填写接口地址'); return }
    if ((form.base_url || '').includes('{WorkspaceId}')) { setAmsg('请把接口地址里的 {WorkspaceId} 替换为真实地址'); return }
    const name = (form.name || '').trim() || form.base_url
    const models = Array.from(new Set([form.model, ...(form.models || []), ...(curRow?.models || [])].map(s => (s || '').trim()).filter(Boolean)))
    if (!models.length) { setAmsg('请填写或选择模型'); return }
    setBusy('save'); setAmsg('')
    try {
      const r = await post('/api/providers', { id: form.id || undefined, name, kind: 'image', base_url: form.base_url.trim(), api_key: form.api_key || '', model: models[0], models, enabled: 1 })
      const pid = r.id || form.id
      await reloadProviders()
      if (makeActive) {
        await post('/api/settings/active_image', { provider_id: pid, model: models[0] })
        await reloadSettings()
      }
      setForm(f => ({ ...f, id: pid, name, models, api_key: '' }))
      setPendingSel(pid)
      setAmsg(makeActive ? `已保存并设为默认图片接口：${name} · ${models[0]}` : `已保存接口：${name}${form.api_key ? '' : '（API Key 留空沿用已保存值）'}`)
    } catch (e) { setAmsg('保存失败：' + (e.message || e)) }
    setBusy('')
  }

  const fetchModels = async () => {
    if (busy) return
    if (!form.base_url) { setAmsg('先填写接口地址'); return }
    setBusy('fetch'); setAmsg('拉取可用模型…')
    try {
      const r = await post('/api/providers/fetch-models', { base_url: form.base_url, api_key: form.api_key, id: form.id })
      if (r && r.ok) {
        const all = r.models || []
        const sorted = [...all.filter(m => IMG_MODEL_RE.test(m)), ...all.filter(m => !IMG_MODEL_RE.test(m))]
        setFetched(sorted)
        setAmsg(`拉取到 ${all.length} 个模型（图片类优先显示${sorted.filter(m => IMG_MODEL_RE.test(m)).length}个），点模型名填入`)
      } else setAmsg('拉取失败：' + ((r && r.detail) || '未知错误'))
    } catch (e) { setAmsg('拉取失败：' + (e.message || e)) }
    setBusy('')
  }

  const testKey = async () => {
    if (busy) return
    if (!form.id) { setAmsg('先保存接口之后再检测'); return }
    setBusy('key'); setAmsg('检测中…')
    try {
      const r = await post(`/api/providers/${form.id}/test`, {})
      setAmsg(r.ok ? `密钥可用（HTTP ${r.status}）` : `检测失败：${r.detail}`)
      await reloadProviders()
    } catch (e) { setAmsg('检测失败：' + (e.message || e)) }
    setBusy('')
  }

  const removeApi = async () => {
    if (!form.id) return
    if (!(await uiConfirm('删除这个图片接口？'))) return
    try {
      await del('/api/providers/' + form.id)
      await reloadProviders()
      setForm({ id: '', name: '', base_url: '', api_key: '', model: '', models: [] })
      setIfKey('local'); setAmsg('已删除接口')
    } catch (e) { setAmsg('删除失败：' + (e.message || e)) }
  }

  const saveLocal = () => { saveSetting('comfyui', cm, '本地出图配置已保存') }
  const shownModels = Array.from(new Set([...(form.models || []), ...(curRow?.models || [])]))

  return (
    <>
      <div className="vid-default">
        <div className="vid-def-main">
          <div className="vid-def-l">
            <div className="vid-def-small">默认图片服务</div>
            <div className="vid-def-name">本机工作流 · ComfyUI Qwen-Image 2512 <span className="ac-tag local">本机能力</span></div>
            <div className="vid-def-sub">本机 = 工作台所在主机 · 当前实例 · 免费跑本机显卡；也可在左侧选择即梦 Seedream 5.5、通义千问图像、GPT-Image 等 API</div>
            <div className="vid-def-tags">
              <span>○ 本机，无需密钥</span>
              <span className={comfyOn ? 'ok' : 'warn'}>● {comfyOn ? '在线' : '离线（用时自动拉起）'}</span>
              <span>· {sys?.comfy?.url || 'http://127.0.0.1:6008'}</span>
              <span>· 本机图片工作流 {okWfs} / {iWfs.length} 可运行</span>
            </div>
          </div>
          <div className="vid-def-ops">
            <span className="vid-op-lb">当前 API 默认</span>
            <span className="vid-op-val" title={activeImgV.provider_id ? (activeProv?.name || '') : ''}>{activeImgV.model ? `${activeProv?.name || '已保存接口'} · ${activeImgV.model}` : '未设置'}</span>
            <button className="btn" onClick={loadSys}>刷新状态</button>
          </div>
        </div>
        <div className="vid-def-note">在左侧选择「本机工作流」或任意图片 API，右侧配置后点「保存并设为图片接口」；图片工坊 / 首页生图会用这里设为默认的 API 接口。本地出图仍走本机 ComfyUI。</div>
      </div>

      <div className="vid-split">
        <aside className="vid-list">
          <div className="vid-list-head">可选接口 <span>{1 + rows.length} 个</span></div>
          <button className={'vid-item' + (ifKey === 'local' ? ' active' : '')} onClick={() => { setIfKey('local'); setAmsg('') }}>
            <span className="vid-item-l">
              <b>{(ifKey === 'local' ? '默认 ' : '') + '本机工作流（ComfyUI · Qwen-Image 2512）'}</b>
              <em>{comfyOn ? '本机 GPU · 在线' : '本机 GPU · 用时自动拉起'} · 工作流 {okWfs}/{iWfs.length}</em>
            </span>
            <span className="vid-item-r">
              <span className="ac-tag local">本机能力</span>
              <i className={'ac-dot ' + (comfyOn ? 'ac-dot-good' : 'ac-dot-bad')} />
              <i className="ac-dot" />
            </span>
          </button>
          {rows.map(row => {
            const p = row.saved
            const cfgOk = !!(p && p.api_key && (p.models || []).length)
            const testCls = p && p.test_ok === 'ok' ? ' ac-dot-good' : p && p.test_ok === 'fail' ? ' ac-dot-bad' : ''
            const sub = p
              ? (p.api_key ? ((p.models || []).length ? `已配置 · ${p.models[0]}` : '已保存 · 未填模型') : '已保存 · 未填 API Key')
              : 'API 按量计费 · 未配置密钥'
            return (
              <button key={row.key} className={'vid-item' + (ifKey === row.key || (form.id && p && p.id === form.id) ? ' active' : '')} onClick={() => pickRow(row)} title={row.base_url || '自定义接口'}>
                <span className="vid-item-l">
                  <b>{row.name}</b>
                  <em>{sub}</em>
                </span>
                <span className="vid-item-r">
                  <span className="ac-tag">API 付费接口</span>
                  <i className={'ac-dot ' + (cfgOk ? 'ac-dot-good' : 'ac-dot-bad')} />
                  <i className={'ac-dot' + testCls} />
                </span>
              </button>
            )
          })}
          <div className="vid-legend">
            <span><i className="ac-dot ac-dot-good" /> 配置 / 在线</span>
            <span><i className="ac-dot" /> 未检测</span>
            <span><i className="ac-dot ac-dot-bad" /> 缺密钥 / 离线</span>
          </div>
        </aside>

        <section className="vid-detail">
          {amsg && <div className="ac-msg" style={{ marginBottom: 8 }}>{amsg}</div>}
          {msg && ifKey === 'local' && <div className="ac-msg" style={{ marginBottom: 8 }}>{msg}</div>}

          {ifKey === 'local' ? (
            <>
              <div className="vid-d-head">
                <div>
                  <b>本机工作流（ComfyUI · Qwen-Image 2512）</b>
                  <div className="vid-d-sub">本机 = 工作台所在主机 · 当前实例 · 用本机显卡出图，免费用、不扣积分；支持文生图与图生图（参考图）</div>
                </div>
                <span className="ac-tag local">本机能力</span>
              </div>
              <div className="vid-field">
                <label>本机 ComfyUI 地址</label>
                <div className="vid-addr">
                  <input readOnly value={sys?.comfy?.url || 'http://127.0.0.1:6008'} />
                  <span className={'vid-state ' + (comfyOn ? 'ok' : 'warn')}>{comfyOn ? '● 在线' : '● 未启动 · 用时自动拉起'}{sys?.comfy?.version ? ' · v' + sys.comfy.version : ''}</span>
                </div>
              </div>
              <div className="ac-form-grid">
                <div><label>启用本地出图</label>
                  <select value={cm.enabled ? '1' : '0'} onChange={e => setComfy({ ...cm, enabled: e.target.value === '1' })}>
                    <option value="1">开启</option><option value="0">关闭</option>
                  </select>
                </div>
                <div><label>工作流模式</label>
                  <select value={cm.mode} onChange={e => setComfy({ ...cm, mode: e.target.value })}>
                    <option value="qwen_image">Qwen-Image 2512</option><option value="checkpoint">经典 Checkpoint</option>
                  </select>
                </div>
                {cm.mode === 'checkpoint' ? (
                  <div className="full"><label>底模 checkpoint</label><input value={cm.checkpoint || ''} onChange={e => setComfy({ ...cm, checkpoint: e.target.value })} /></div>
                ) : (
                  <>
                    <div><label>主模型 UNet</label><input value={cm.unet || ''} onChange={e => setComfy({ ...cm, unet: e.target.value })} /></div>
                    <div><label>文本编码器 CLIP</label><input value={cm.clip || ''} onChange={e => setComfy({ ...cm, clip: e.target.value })} /></div>
                    <div><label>VAE</label><input value={cm.vae || ''} onChange={e => setComfy({ ...cm, vae: e.target.value })} /></div>
                    <div><label>LoRA（可空）</label><input value={cm.lora || ''} onChange={e => setComfy({ ...cm, lora: e.target.value })} /></div>
                    <div><label>步数 steps</label><input type="number" value={cm.steps ?? 30} onChange={e => setComfy({ ...cm, steps: Number(e.target.value) })} /></div>
                    <div><label>CFG</label><input type="number" step="0.1" value={cm.cfg ?? 3.0} onChange={e => setComfy({ ...cm, cfg: Number(e.target.value) })} /></div>
                  </>
                )}
              </div>
              <div className="row-gap" style={{ marginTop: 10 }}>
                <button className="btn primary" onClick={saveLocal}>保存本地出图配置</button>
                <button className="btn" onClick={loadSys}>刷新状态</button>
                <button className="btn" onClick={() => { location.hash = '#/images' }}>打开图片工坊 →</button>
              </div>
              <div className="vid-field" style={{ marginTop: 12 }}>
                <label>本机图片工作流（{okWfs} / {iWfs.length} 可运行）</label>
                <div className="vid-adapters">
                  <div className="img-wfl">
                    {iWfs.length ? iWfs.map(w => (
                      <div className="img-wfl-row" key={w.id} title={w.description || w.name}>
                        <b>{w.name}</b>
                        <span className={w.runnable ? 'ok' : 'bad'}>{w.runnable ? '可运行' : `缺 ${(w.missingNodes || []).length + (w.missingModels || []).length} 项依赖`}</span>
                      </div>
                    )) : <div className="vid-readonly">暂无本机图片工作流（请检查 ComfyUI / 工作流库）</div>}
                  </div>
                  <button className="btn small" onClick={() => { location.hash = '#/workflows?use=image' }}>打开工作流库 →</button>
                </div>
              </div>
              <div className="vid-hint">本机出图默认 Qwen-Image 2512，可在上方切换「经典 Checkpoint」或在工作流库直接用 P1–P5 / MOSS / H3 Image 等工作流；GPU 被占用时自动排队。</div>
            </>
          ) : (
            <>
              <div className="vid-d-head">
                <div>
                  <b>{(curRow && curRow.name) || form.name || '图片 API 接口'}</b>
                  <div className="vid-d-sub">{curRow?.hint || 'OpenAI 兼容图片接口：/images/generations（文生图）与 /images/edits（参考图编辑）'}</div>
                </div>
                <span className="ac-tag">API 付费接口</span>
              </div>
              <div className="vid-field">
                <label>接口地址 Base URL</label>
                <input value={form.base_url} onChange={e => setForm({ ...form, base_url: e.target.value })} placeholder="https://ark.cn-beijing.volces.com/api/v3" style={{ width: '100%' }} />
              </div>
              <div className="ac-form-grid">
                <div className="ac-fld full">
                  <label>模型</label>
                  <div className="ac-inline">
                    <input value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} placeholder="如 doubao-seedream-5-5-261028" />
                    <button className="btn" disabled={busy === 'fetch'} onClick={fetchModels}>{busy === 'fetch' ? '拉取中…' : '拉取可用模型'}</button>
                  </div>
                  {fetched.length > 0 && (
                    <div className="ac-pill-row">
                      {fetched.slice(0, 36).map(m => (
                        <span key={m} className={'ac-pill' + (form.model === m ? ' on' : '')} onClick={() => setForm(f => ({ ...f, model: m, models: Array.from(new Set([m, ...(f.models || [])])) }))}>{m}</span>
                      ))}
                    </div>
                  )}
                  {shownModels.filter(m => !fetched.includes(m)).length > 0 && (
                    <div className="ac-pill-row">
                      {shownModels.filter(m => !fetched.includes(m)).map(m => (
                        <span key={m} className={'ac-pill' + (form.model === m ? ' on' : '')} onClick={() => setForm(f => ({ ...f, model: m, models: Array.from(new Set([m, ...(f.models || [])])) }))}>{m}</span>
                      ))}
                    </div>
                  )}
                  <div className="hint" style={{ marginTop: 6 }}>点上方胶囊快速切换模型；也可手动填写模型 ID（如即梦 Seedream 5.5：doubao-seedream-5-5-261028）。</div>
                </div>
                <div className="ac-fld">
                  <label>名称</label>
                  <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="显示名称" />
                </div>
                <div className="ac-fld full">
                  <label>API Key {form.id && <span className="hint">（已保存，留空表示不修改）</span>}</label>
                  <input type="password" value={form.api_key} onChange={e => setForm({ ...form, api_key: e.target.value })} placeholder="粘贴 API Key" />
                </div>
              </div>
              <div className="ac-actions">
                <button className="btn primary" disabled={busy === 'save'} onClick={() => saveApi(true)}>{busy === 'save' ? '保存中…' : '保存并设为图片接口'}</button>
                <button className="btn" disabled={busy === 'save'} onClick={() => saveApi(false)}>仅保存</button>
                <button className="btn" disabled={busy === 'key' || !form.id} onClick={testKey}>{busy === 'key' ? '检测中…' : '检测密钥（免费）'}</button>
                {form.id && <button className="btn danger" onClick={removeApi}>删除</button>}
                <button className="btn" onClick={() => { setMsg && setMsg(''); location.hash = '#/images' }}>打开图片工坊 →</button>
              </div>
              {activeImgV.provider_id && form.id && activeImgV.provider_id === form.id && <div className="hint" style={{ marginTop: 8 }}>当前默认图片接口：{form.name} · {activeImgV.model}</div>}
              <div className="vid-hint">保存后会写入「11 模型服务商与密钥」（类型：图片模型）并设为默认图片接口；首页/图片工坊/画布选择「API 调用」时会列出这里的模型。参考图：火山方舟即梦走 /images/generations 的 image 参数，OpenAI 兼容接口走 /images/edits。</div>
            </>
          )}
        </section>
      </div>
    </>
  )
}
