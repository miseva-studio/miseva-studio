import { useEffect, useState } from 'react'
import { loadTabOrder, effectiveOrder } from '../tabOrderStore.js'

/* 按项目记忆页签顺序：返回 { order, keys, setOrder }；切换项目时重新读取该项目自己的顺序 */
export default function useTabOrder(scope, pid, defaults) {
  const defaultsSig = Array.isArray(defaults) ? defaults.join('|') : ''
  const [order, setOrderState] = useState(() => loadTabOrder(scope, pid, defaults))
  useEffect(() => {
    setOrderState(loadTabOrder(scope, pid, defaults))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, pid, defaultsSig])
  const setOrder = (arr) => setOrderState(Array.isArray(arr) ? arr : [])
  return { order, keys: effectiveOrder(order, defaults), setOrder }
}
