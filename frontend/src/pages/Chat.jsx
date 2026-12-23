import React, { useEffect, useState } from 'react'
import ChatRoom from '../components/ChatRoom.jsx'
import useChat from '../hooks/useChat.js'
import useHome from '../hooks/useHome.js'
import { get } from '../api.js'
import { toast } from '../ui.js'

const readLs = (k) => { try { return localStorage.getItem(k) || '' } catch (e) { return '' } }
const writeLs = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k) } catch (e) {} }

export default function Chat(P) {
  const { pid, settings, ensureProject, now } = P
  const [experts, setExperts] = useState([])
  const [expertId, setExpertId] = useState(() => readLs('aistudio_chat_expert'))
  const [kbs, setKbs] = useState([])
  const [kbId, setKbId] = useState(() => readLs('aistudio_chat_kb'))

  const loadExperts = async () => {
    try {
      const list = (await get('/api/experts')) || []
      setExperts(list)
      setExpertId(id => {
        if (id && !list.some(e => e.id === id)) { writeLs('aistudio_chat_expert', ''); return '' }
        return id
      })
    } catch (e) {}
  }
  const loadKbs = async () => {
    try {
      const raw = (await get('/api/kb')) || []
      // 当前项目联动的知识库排前面，其余保持原顺序
      const list = raw.slice().sort((a, b) => {
        const ap = (a.project_id && a.project_id === pid) ? 0 : 1
        const bp = (b.project_id && b.project_id === pid) ? 0 : 1
        return ap - bp
      })
      setKbs(list)
      setKbId(id => {
        // 知识库与项目解耦：可自由选择任意知识库，只清理已不存在的库
        const cur = list.find(k => k.id === id)
        if (id && !cur) { writeLs('aistudio_chat_kb', ''); return '' }
        return id
      })
    } catch (e) {}
  }
  useEffect(() => { loadExperts(); loadKbs() }, [pid])

  const pickExpert = (id) => { setExpertId(id || ''); writeLs('aistudio_chat_expert', id || '') }
  const pickKb = (id) => {
    const v = id || ''
    if (v !== kbId) {
      toast(v ? '已切换知识库，后续对话将不再使用切换前的上下文' : '已关闭知识库，后续对话将不再使用切换前的上下文')
    }
    setKbId(v); writeLs('aistudio_chat_kb', v)
  }

  const chat = useChat({ pid, settings, expertId, kbId })
  const home = useHome({ pid, settings, ensureProject, now })
  if (!pid) return <div className="page"><div className="empty-tip">先在左侧新建或选择一个项目</div></div>
  return (
    <ChatRoom {...chat} pid={pid} home={home} chatPickers={{
      experts, expertId, kbs, kbId, curPid: pid, pickExpert, pickKb, refreshExperts: loadExperts, refreshKbs: loadKbs,
    }} />
  )
}
