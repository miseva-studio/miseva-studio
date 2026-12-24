import React from 'react'
import { EXTRA_KINDS, KINDS, catOf, fmtSize, fmtTime, kindText } from '../assetsConstants.js'
import Thumb from './AssetThumb.jsx'
import useTabOrder from '../hooks/useTabOrder.js'
import TabSortButton from './TabSortButton.jsx'

/* 素材库视图切换：顺序按项目记忆（共用 tabOrderStore） */
const VIEW_DEFAULTS = ['big', 'small', 'list', 'detail']
const VIEW_META = { big: { ic: '▦', lb: '大图标' }, small: { ic: '▤', lb: '小图标' }, list: { ic: '☰', lb: '列表' }, detail: { ic: '▥', lb: '详细信息' } }
const VIEW_LABELS = { big: '大图标', small: '小图标', list: '列表', detail: '详细信息' }

/* 素材库 · 在册资产：筛选 / 视图切换 / 多选 / 网格与列表 */
export default function AssetLibraryCard(P) {
  const {
    abnormal, assets, clearSel, kindFilter, list, load, loading, openQuote, pMap, pid, q, removeAsset, removeSelected, sel,
    selectAll, setKindFilter, setPreview, setQ, setView, toggleSel, view,
  } = P
  const viewOrder = useTabOrder('assets', pid || '', VIEW_DEFAULTS)

  const rowActions = (a) => (
    <div className="lib-row-actions">
      <button className="lib-mini" onClick={() => setPreview(a)}>预览</button>
      {catOf(a) === 'audio' && a.exists !== false && (
        <button className="lib-mini" onClick={() => { const au = new Audio(a.url); au.play().catch(() => {}) }}>试听</button>
      )}
      <button className="lib-mini danger" onClick={() => removeAsset(a)}>删除</button>
    </div>
  )

  return (
    <div className="lib-card">
      <div className="lib-head">
        <div className="lib-head-left">
          <h2>在册资产</h2>
          <span className="lib-count">{list.length} 项</span>
          <select className="lib-pill" value={kindFilter} onChange={e => setKindFilter(e.target.value)}>
            <option value="">按资产类型分类</option>
            {KINDS.map(x => <option key={x.k} value={x.k}>{x.k} · {x.name}</option>)}
            {EXTRA_KINDS.map(x => <option key={x.k} value={x.k}>{x.k} · {x.name}</option>)}
          </select>
          <input className="lib-search" value={q} onChange={e => setQ(e.target.value)} placeholder="搜索素材名称" />
          <span className={'lib-abn' + (abnormal ? ' bad' : '')} title="检测在册素材的磁盘文件是否缺失">异常 {abnormal}</span>
          <button className="lib-help tip-left" data-tip="项目视图按段绑定、首帧/参考图和项目资产记录归类；跨项目复用的素材会出现在多个项目下。未引用的素材归入「未关联项目」。">?</button>
        </div>
        <div className="lib-views">
          {viewOrder.keys.map(k => {
            const m = VIEW_META[k]
            if (!m) return null
            return <button key={k} className={'lib-view-btn' + (view === k ? ' active' : '')} onClick={() => setView(k)} title={m.lb}>{m.ic} {m.lb}</button>
          })}
          <TabSortButton scope="assets" pid={pid || ''} order={viewOrder.order} defaults={VIEW_DEFAULTS} labels={VIEW_LABELS} onChange={viewOrder.setOrder} onImported={P.reloadPrefs}
            title="素材库视图顺序" tip="按项目分别保存在当前浏览器，不影响其他项目；导出 / 导入会同时带走各项目的当前视图与类型筛选。" wrapClass="lib-view-sort-wrap" btnClass="lib-view-btn" />
        </div>
      </div>

      <div className="lib-toolbar">
        <button className="lib-chip" onClick={selectAll}>全选素材</button>
        <button className="lib-chip" onClick={clearSel}>取消选择</button>
        <span className="lib-selcount">已选 {sel.size} 项</span>
        <button className="lib-chip accent" onClick={openQuote}>引用所选</button>
        <button className="lib-chip danger" disabled={!sel.size} onClick={removeSelected} title="从素材库删除所选（仅解除登记，磁盘文件保留）">删除所选{sel.size ? `（${sel.size}）` : ''}</button>
        <button className="lib-chip" onClick={load} title="重新扫描素材库">刷新</button>
      </div>

      {loading ? (
        <div className="lib-empty">加载中…</div>
      ) : !list.length ? (
        <div className="lib-empty">{assets.length ? '没有找到符合名称的素材' : '素材库为空，可在上方上传登记'}</div>
      ) : view === 'big' ? (
        <div className="lib-grid big">
          {list.map(a => (
            <div key={a.id} className={'lib-item' + (sel.has(a.id) ? ' sel' : '') + (a.exists === false ? ' bad' : '')} onClick={() => setPreview(a)}>
              <input type="checkbox" className="lib-check" checked={sel.has(a.id)} onClick={e => e.stopPropagation()} onChange={() => toggleSel(a.id)} />
              <button className="lib-del-x" title="从素材库删除（仅解除登记，磁盘文件保留）" onClick={e => { e.stopPropagation(); removeAsset(a) }}>×</button>
              <div className="lib-thumb"><Thumb a={a} /></div>
              <div className="lib-meta">
                <div className="lib-name" title={a.name}>{a.name || '未命名'}</div>
                <div className="lib-sub"><span>{kindText(a.kind)}</span><span>{a.project_id ? (pMap[a.project_id] || '项目') : '共享'}</span></div>
              </div>
            </div>
          ))}
        </div>
      ) : view === 'small' ? (
        <div className="lib-grid small">
          {list.map(a => (
            <div key={a.id} className={'lib-item sm' + (sel.has(a.id) ? ' sel' : '') + (a.exists === false ? ' bad' : '')} onClick={() => setPreview(a)}>
              <input type="checkbox" className="lib-check" checked={sel.has(a.id)} onClick={e => e.stopPropagation()} onChange={() => toggleSel(a.id)} />
              <button className="lib-del-x" title="从素材库删除（仅解除登记，磁盘文件保留）" onClick={e => { e.stopPropagation(); removeAsset(a) }}>×</button>
              <div className="lib-thumb"><Thumb a={a} small /></div>
              <div className="lib-name" title={a.name}>{a.name || '未命名'}</div>
            </div>
          ))}
        </div>
      ) : view === 'list' ? (
        <div className="lib-rows">
          {list.map(a => (
            <div key={a.id} className={'lib-row' + (sel.has(a.id) ? ' sel' : '') + (a.exists === false ? ' bad' : '')}>
              <input type="checkbox" checked={sel.has(a.id)} onChange={() => toggleSel(a.id)} />
              <div className="lib-row-thumb" onClick={() => setPreview(a)}><Thumb a={a} small /></div>
              <div className="lib-row-main">
                <div className="lib-name" title={a.name}>{a.name || '未命名'}</div>
                <div className="lib-sub">
                  <span className="lib-tag">{kindText(a.kind)}</span>
                  <span>{a.project_id ? (pMap[a.project_id] || '项目') : '共享素材'}</span>
                  <span>{fmtSize(a.size)}</span>
                </div>
              </div>
              {rowActions(a)}
            </div>
          ))}
        </div>
      ) : (
        <div className="lib-table-wrap">
          <table className="lib-table">
            <thead>
              <tr>
                <th style={{ width: 34 }}></th>
                <th>素材名称与文件</th>
                <th style={{ width: 150 }}>类型</th>
                <th style={{ width: 130 }}>关联项目</th>
                <th style={{ width: 90 }}>大小</th>
                <th style={{ width: 140 }}>登记时间</th>
                <th style={{ width: 170 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map(a => (
                <tr key={a.id} className={(sel.has(a.id) ? 'sel ' : '') + (a.exists === false ? 'bad' : '')}>
                  <td><input type="checkbox" checked={sel.has(a.id)} onChange={() => toggleSel(a.id)} /></td>
                  <td>
                    <div className="lib-dt-name">
                      <div className="lib-row-thumb" onClick={() => setPreview(a)}><Thumb a={a} small /></div>
                      <div>
                        <div className="lib-name" title={a.name}>{a.name || '未命名'}</div>
                        <div className="lib-path" title={a.path}>{a.exists === false ? '文件异常：' : ''}{a.path}</div>
                      </div>
                    </div>
                  </td>
                  <td>{kindText(a.kind)}</td>
                  <td>{a.project_id ? (pMap[a.project_id] || '项目') : '共享素材'}</td>
                  <td>{fmtSize(a.size)}</td>
                  <td>{fmtTime(a.created_at)}</td>
                  <td>{rowActions(a)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
