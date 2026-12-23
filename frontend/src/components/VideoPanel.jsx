import React from 'react'
import ProviderManager from './ProviderManager.jsx'

export default function VideoPanel(P) {
  const { get, msg, providers, reloadProviders, reloadSettings, saveSetting, setMsg, setSub, setVideoBackup, setVideoFailSwitch, setVideoIf, setVideoInterp, setVideoInterpX, setVideoWf, settings, sys, vWfs, videoBackup, videoFailSwitch, videoIf, videoInterp, videoInterpX, videoWf } = P
  return (
    <>
{(() => {
          const list = vWfs
          const ok = list.filter(w => w.runnable).length
          const cur = list.find(w => w.id === videoWf) || list.find(w => w.runnable) || list[0] || null
          const comfyOnline = !!sys?.comfy?.online
          const cloudConfigured = providers.some(p => p.kind === 'video')
          const activeV = settings?.active_video || {}
          const activeVProv = providers.find(p => p.id === activeV.provider_id)
          const testVideo = async () => {
            setMsg('正在测试本机视频服务…')
            try {
              const st = await get('/api/system/status')
              const on = !!st?.comfy?.online
              setMsg(on ? `本机 MiniMax H3 视频服务正常 · ComfyUI 在线${st?.comfy?.version ? ' v' + st.comfy.version : ''} · 可用 ${st?.gpu?.name || 'GPU'} ${st?.gpu?.total_gb || ''}G` : '本机 ComfyUI 未启动，生成时会自动拉起（约 15–40 秒）')
            } catch (e) { setMsg('测试失败：' + (e.message || e)) }
          }
          const saveInterp = (k) => {
            try { localStorage.setItem('aistudio_video_interp', k) } catch (e) {}
            setVideoInterp(k)
            if (saveSetting) saveSetting('video', { ...(settings?.video || {}), interp: k, interp_x: Number(videoInterpX) || 2 }, '后期补帧设置已保存')
          }
          const saveInterpX = (v) => {
            try { localStorage.setItem('aistudio_video_interp_x', v) } catch (e) {}
            setVideoInterpX(v)
            if (saveSetting) saveSetting('video', { ...(settings?.video || {}), interp: videoInterp, interp_x: Number(v) || 2 }, '补帧倍率已保存')
          }
          return (
            <>
              <div className="vid-default">
                <div className="vid-def-main">
                  <div className="vid-def-l">
                    <div className="vid-def-small">默认视频服务</div>
                    <div className="vid-def-name">MiniMax H3 视频（本机 ComfyUI） <span className="ac-tag local">本机能力</span></div>
                    <div className="vid-def-sub">本机 = 工作台所在主机 · 当前实例 · int8 五件套 + fastH3/fl2va 权重在盘，无需密钥、不按次计费</div>
                    <div className="vid-def-tags">
                      <span>○ 本机，无需密钥</span>
                      <span className={comfyOnline ? 'ok' : 'warn'}>● {comfyOnline ? '在线 · 用时自动拉起' : '未启动 · 用时自动拉起'}</span>
                      <span>· {new Date().toLocaleTimeString('zh-CN', { hour12: false })}</span>
                      <span>· 视频工作流 {ok} / {list.length} 可运行</span>
                    </div>
                  </div>
                  <div className="vid-def-ops">
                    <span className="vid-op-lb">备用</span>
                    <select value={videoBackup} onChange={e => setVideoBackup(e.target.value)}>
                      <option value="">不指定</option>
                      <option value="cloud">MiniMax H3 视频（AutoDL 云端）</option>
                    </select>
                    <label className="vid-chk"><input type="checkbox" checked={videoFailSwitch} onChange={e => setVideoFailSwitch(e.target.checked)} /> 失败切换</label>
                    <button className="btn" onClick={testVideo}>测试连接</button>
                  </div>
                </div>
                <div className="vid-def-note">先在「生成参数」里选择画幅与时长；本机显卡运行，空闲时按需拉起；失败且勾选「失败切换」时切到备用接口。</div>
              </div>

              <div className="vid-block">
                <div className="vid-block-head">
                  <b>后期默认补帧</b>
                  <span>当前可用显卡：{sys?.gpu?.name ? `${sys.gpu.name} ${sys.gpu.total_gb}G` : '未检测到可用显卡'}</span>
                </div>
                <div className="vid-interp-row">
                  <div className="vid-interp-tabs">
                    {[['off', '关闭补帧'], ['rife', 'RIFE · 快速'], ['film', 'FILM'], ['gmfss', 'GMFSS Fortuna']].map(([k, lb]) => (
                      <button key={k} className={'vid-interp-tab' + (videoInterp === k ? ' active' : '')} onClick={() => saveInterp(k)}>{lb}</button>
                    ))}
                  </div>
                  <div className="vid-interp-x">
                    <label>补帧倍率</label>
                    <select value={videoInterpX} onChange={e => saveInterpX(e.target.value)}>
                      <option value="2">2 倍</option>
                      <option value="3">3 倍</option>
                      <option value="4">4 倍</option>
                    </select>
                  </div>
                  <div className="vid-interp-desc">{videoInterp === 'off' ? '已关闭：本机工作流生成视频后直接输出原片，不做补帧。' : `日常成片优先试这一档，适合想尽快把帧率补到 30/60fps 的镜头；生成后用所选算法补帧 ${videoInterpX} 倍（结果会在任务结果里作为新素材返回，原片保留）。`}</div>
                </div>
              </div>

              <div className="vid-split">
                <aside className="vid-list">
                  <div className="vid-list-head">可选接口 <span>{2} 个</span></div>
                  <button className={'vid-item' + (videoIf === 'local' ? ' active' : '')} onClick={() => setVideoIf('local')}>
                    <span className="vid-item-l">
                      <b>{videoIf === 'local' ? '默认 ' : ''}MiniMax H3 视频（本机 ComfyUI）</b>
                      <em>{comfyOnline ? '本机 GPU · 在线' : '本机 GPU · 用时自动拉起'}</em>
                    </span>
                    <span className="vid-item-r">
                      <span className="ac-tag local">本机能力</span>
                      <i className={'ac-dot ' + (comfyOnline ? 'ac-dot-good' : 'ac-dot-bad')} />
                      <i className="ac-dot" />
                    </span>
                  </button>
                  <button className={'vid-item' + (videoIf === 'cloud' ? ' active' : '')} onClick={() => setVideoIf('cloud')}>
                    <span className="vid-item-l">
                      <b>MiniMax H3 视频（AutoDL 云端）</b>
                      <em>{cloudConfigured ? '云端接口 · 按量付费' : '未配置云端密钥 · 可按量付费接入'}</em>
                    </span>
                    <span className="vid-item-r">
                      <span className="ac-tag">API 付费接口</span>
                      <i className={'ac-dot ' + (cloudConfigured ? 'ac-dot-good' : 'ac-dot-bad')} />
                      <i className="ac-dot" />
                    </span>
                  </button>
                  <div className="vid-legend">
                    <span><i className="ac-dot ac-dot-good" /> 正常</span>
                    <span><i className="ac-dot" /> 未启动</span>
                    <span><i className="ac-dot ac-dot-bad" /> 缺密钥 / 不通</span>
                    <span><i className="ac-dot" /> 未检测</span>
                  </div>
                </aside>

                <section className="vid-detail">
                  {msg && <div className="ac-msg" style={{ marginBottom: 8 }}>{msg}</div>}
                  {videoIf === 'local' ? (
                    <>
                      <div className="vid-d-head">
                        <div>
                          <b>MiniMax H3 视频（本机 ComfyUI）</b>
                          <div className="vid-d-sub">本机 = 工作台所在主机 · 当前实例 · 用本机显卡跑 MiniMax H3（带原生音轨），不扣积分</div>
                        </div>
                        <span className="ac-tag local">本机能力</span>
                      </div>
                      <div className="vid-field">
                        <label>内置 H3 适配器</label>
                        <div className="vid-adapters">
                          <select value={cur ? cur.id : ''} onChange={e => setVideoWf(e.target.value)}>
                            {!list.length && <option value="">暂无视频工作流</option>}
                            {list.map((w, i) => <option key={w.id} value={w.id}>{`V${i + 1} · ${w.name}${w.runnable ? '' : '（缺依赖）'}`}</option>)}
                          </select>
                          {cur && (
                            <div className="vid-adapter-info">
                              <b>{cur.name}</b>
                              <span>{cur.runnable ? '依赖完整，可直接运行' : `缺少 ${(cur.missingNodes?.length || 0) + (cur.missingModels?.length || 0)} 项依赖`} · {cur.nodeCount || 0} 节点</span>
                              {cur.desc && <em>{cur.desc}</em>}
                              <button className="btn small" onClick={() => { location.hash = '#/workflows?use=video' }}>打开工作流库 →</button>
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="vid-field">
                        <label>生成参数</label>
                        <div className="vid-readonly">到手动生成或导演台，在所选工作流出口里设置（画幅、时长、参考图等）。</div>
                      </div>
                      <div className="vid-field">
                        <label>本机 ComfyUI 地址</label>
                        <div className="vid-addr">
                          <input readOnly value={sys?.comfy?.url || 'http://127.0.0.1:6008'} />
                          <span className={'vid-state ' + (comfyOnline ? 'ok' : 'warn')}>{comfyOnline ? '● 在线' : '● 未启动 · 用时自动拉起'}{sys?.comfy?.version ? ' · v' + sys.comfy.version : ''}</span>
                        </div>
                      </div>
                      <div className="vid-hint">本机 5 套 H3 适配器 · int8 五件套 + fastH3/fl2va 权重在盘；时长按分辨率实测上限（H-10，如 864×480 无压 / 1344×768 ≤5s）；缺省 20 步画质档，可在工作流里调整。</div>
                    </>
                  ) : (
                    <>
                      <div className="vid-d-head">
                        <div>
                          <b>MiniMax H3 视频（AutoDL 云端）</b>
                          <div className="vid-d-sub">云端按量计费接口，需要配置 API 密钥；适合本机显卡被占用时备用。</div>
                        </div>
                        <span className="ac-tag">API 付费接口</span>
                      </div>
                      <div className="vid-field">
                        <label>云端视频接口（官方渠道 / 积分接口）</label>
                        <div className="vid-cloud-empty">
                          {activeVProv && activeV.model
                            ? `当前云端视频接口：${activeVProv.name} · ${activeV.model}（在下方选择官方渠道并填写 API Key 后可设为当前，生成入口走 /api/videos/generate）`
                            : (cloudConfigured ? '已检测到视频接口，请在下方选择并设为当前视频接口。' : '还没有配置云端视频接口，请在下方选择官方渠道并填写 API Key。')}
                        </div>
                      </div>
                      <ProviderManager providers={providers} reloadProviders={reloadProviders} settings={settings} reloadSettings={reloadSettings} mode="video" />
                      <div className="vid-hint">官方渠道：火山方舟 · Seedance 2.6 / 2.5、阿里云百炼 · HappyWan；其他积分/中转视频接口可选「自定义视频接口」。也可以在本机 ComfyUI 空闲时继续使用本机服务，不产生云端费用。</div>
                    </>
                  )}
                </section>
              </div>
            </>
          )
        })()}
    </>
  )
}
