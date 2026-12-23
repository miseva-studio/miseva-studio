export async function req(url, opts = {}) {
  const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts })
  if (!r.ok) {
    if (r.status === 401) { try { window.dispatchEvent(new Event('aistudio-unauthorized')) } catch (e) {} }
    let msg = r.statusText
    try { const j = await r.json(); msg = j.detail || JSON.stringify(j) } catch (e) {}
    throw new Error(msg)
  }
  return r.json()
}
export const get = (url) => req(url, { cache: 'no-store' })
export const post = (url, body) => req(url, { method: 'POST', body: JSON.stringify(body || {}) })
export const patch = (url, body) => req(url, { method: 'PATCH', body: JSON.stringify(body || {}) })
export const del = (url) => req(url, { method: 'DELETE' })

export async function streamChat(body, onEvent) {
  const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) {
    if (r.status === 401) { try { window.dispatchEvent(new Event('aistudio-unauthorized')) } catch (e) {} }
    throw new Error('请求失败: ' + r.status)
  }
  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let idx
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2)
      let ev = 'message', data = ''
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim()
        else if (line.startsWith('data:')) data += line.slice(5).trim()
      }
      try { onEvent(ev, data ? JSON.parse(data) : {}) } catch (e) {}
    }
  }
}
