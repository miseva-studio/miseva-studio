import React, { useState } from 'react'
import useAssets from '../hooks/useAssets.js'
import AssetRegisterTop from '../components/AssetRegisterTop.jsx'
import AssetLibraryCard from '../components/AssetLibraryCard.jsx'
import AssetPreviewModal from '../components/AssetPreviewModal.jsx'
import AssetQuoteModal from '../components/AssetQuoteModal.jsx'
import AssetInsightModal from '../components/AssetInsightModal.jsx'

export default function Assets({ pid, now }) {
  const lib = useAssets({ pid, now })
  const [insOpen, setInsOpen] = useState(false)
  return (
    <div className="page lib-page">
      <div className="lib-insight-bar">
        <button className="btn small" onClick={() => setInsOpen(true)} title="资产洞察：变体家族 / 母版视觉描述 / 原文语义证据 / 引用归属">◈ 资产洞察 · 变体与引用</button>
      </div>
      <AssetRegisterTop {...lib} />
      <AssetLibraryCard {...lib} pid={pid} />
      {lib.preview && <AssetPreviewModal {...lib} />}
      {lib.quoteOpen && <AssetQuoteModal {...lib} />}
      {insOpen && <AssetInsightModal pid={pid} open={insOpen} onClose={() => setInsOpen(false)} />}
    </div>
  )
}
