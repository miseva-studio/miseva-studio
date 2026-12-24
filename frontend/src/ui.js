// 全局轻量 UI：替代浏览器原生 alert/confirm/prompt，统一风格，不阻塞页面
import { remOn } from './reminders.js'
import './auiDetails.css'
export function toast(msg, ms = 2600) {
  // 操作成功提醒关闭后，非错误类消息不弹（失败/错误/提示类一直显示）
  if (remOn('success') === false && !/失败|错误|无法|不能|请先|未|异常|取消|不足|超时|无效|禁止|拒绝|还没|不存在|没有|缺/.test(String(msg || ''))) return
  let box = document.getElementById('aui-toasts')
  if (!box) {
    box = document.createElement('div')
    box.id = 'aui-toasts'
    box.className = 'aui-toasts'
    document.body.appendChild(box)
  }
  const el = document.createElement('div')
  el.className = 'aui-toast'
  el.textContent = String(msg == null ? '' : msg)
  box.appendChild(el)
  setTimeout(() => { try { el.remove() } catch (e) {} }, ms)
}

export function uiAlert(msg) {
  toast(msg, 3600)
  return Promise.resolve(true)
}

export function uiConfirm(msg, okText = '确认', cancelText = '取消', details = null) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div')
    wrap.className = 'aui-mask'
    wrap.innerHTML = '<div class="aui-box"><div class="aui-msg"></div><div class="aui-details-slot"></div><div class="aui-btns"><button class="aui-btn" data-x="0">取消</button><button class="aui-btn danger" data-x="1"></button></div></div>'
    wrap.querySelector('.aui-msg').textContent = String(msg || '')
    // 可选明细：可折叠清单（details = { summary, lines:[...] 或 items:[{id,text,kind}]，items 可配合 onPick 点击定位行）
    if (details && typeof details === 'object') {
      const lines = Array.isArray(details.lines) ? details.lines : (details.text ? String(details.text).split('\n') : [])
      const items = Array.isArray(details.items) ? details.items.filter(x => x && (typeof x === 'string' || typeof x.text === 'string')) : []
      if (lines.length || items.length || details.summary) {
        const det = document.createElement('details')
        det.className = 'aui-details'
        const sum = document.createElement('summary')
        sum.textContent = String(details.summary || `查看明细（${items.length || lines.length} 条）`) + (details.onPick ? '（点击行可定位到该段并取消本次确认）' : '')
        det.appendChild(sum)
        if (items.length) {
          const listEl = document.createElement('div')
          listEl.className = 'aui-details-body aui-details-items'
          items.forEach(it => {
            const btn = document.createElement('button')
            btn.type = 'button'
            const kind = (typeof it === 'object' && it.kind) ? String(it.kind).replace(/[^a-z]/g, '') : ''
            btn.className = 'aui-details-item' + (kind ? ' ' + kind : '')
            btn.textContent = typeof it === 'string' ? it : String(it.text || '')
            btn.title = details.onPick ? '点击定位到该段（并取消本次确认）' : ''
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation()
              try { if (details.onPick) details.onPick(it) } catch (e) {}
              det.open = true
              done(false)
            })
            listEl.appendChild(btn)
          })
          det.appendChild(listEl)
        } else {
          const body = document.createElement('div')
          body.className = 'aui-details-body'
          body.textContent = lines.join('\n')
          det.appendChild(body)
        }
        const slot = wrap.querySelector('.aui-details-slot')
        if (slot) slot.appendChild(det)
      }
    }
    wrap.querySelector('[data-x="1"]').textContent = okText
    wrap.querySelector('[data-x="0"]').textContent = cancelText
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(v) }
    const onKey = (e) => { if (e.key === 'Escape') done(false); if (e.key === 'Enter') done(true) }
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) return done(false)
      const b = e.target.closest && e.target.closest('[data-x]')
      if (b) done(b.dataset.x === '1')
    })
    document.addEventListener('keydown', onKey)
    document.body.appendChild(wrap)
  })
}

/* 删除确认：必须输入完整名称后才能点击确认 */
export function uiTypeConfirm(msg, expect, okText = '确认删除') {
  const target = String(expect == null ? '' : expect).trim()
  return new Promise((resolve) => {
    const wrap = document.createElement('div')
    wrap.className = 'aui-mask'
    wrap.innerHTML = '<div class="aui-box"><div class="aui-msg"></div><div class="aui-sub"></div><input class="aui-input" autocomplete="off" /><div class="aui-btns"><button class="aui-btn" data-x="0">取消</button><button class="aui-btn danger" data-x="1" disabled></button></div></div>'
    wrap.querySelector('.aui-msg').textContent = String(msg || '')
    wrap.querySelector('.aui-sub').textContent = '请输入完整名称以确认：'
    const inp = wrap.querySelector('.aui-input')
    const okBtn = wrap.querySelector('[data-x="1"]')
    inp.placeholder = target
    okBtn.textContent = okText
    const sync = () => { okBtn.disabled = inp.value.trim() !== target }
    inp.addEventListener('input', sync)
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(v) }
    const onKey = (e) => { if (e.key === 'Escape') done(false); if (e.key === 'Enter' && inp.value.trim() === target) done(true) }
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) return done(false)
      const b = e.target.closest && e.target.closest('[data-x]')
      if (!b || b.disabled) return
      done(b.dataset.x === '1')
    })
    document.addEventListener('keydown', onKey)
    document.body.appendChild(wrap)
    setTimeout(() => inp.focus(), 30)
  })
}

export function uiPrompt(label, def = '') {
  return new Promise((resolve) => {
    const wrap = document.createElement('div')
    wrap.className = 'aui-mask'
    wrap.innerHTML = '<div class="aui-box"><div class="aui-msg"></div><input class="aui-input" /><div class="aui-btns"><button class="aui-btn" data-x="0">取消</button><button class="aui-btn primary" data-x="1">确定</button></div></div>'
    wrap.querySelector('.aui-msg').textContent = String(label || '')
    const inp = wrap.querySelector('.aui-input')
    inp.value = def || ''
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(v) }
    const onKey = (e) => { if (e.key === 'Escape') done(null); if (e.key === 'Enter') done(inp.value) }
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) return done(null)
      const b = e.target.closest && e.target.closest('[data-x]')
      if (b) done(b.dataset.x === '1' ? inp.value : null)
    })
    document.addEventListener('keydown', onKey)
    document.body.appendChild(wrap)
    setTimeout(() => inp.focus(), 30)
  })
}

export function initUI() {
  if (window.__aui_init) return
  window.__aui_init = true
  window.alert = (m) => { toast(m, 3600) }
}
