import React from 'react'
import useAssets from '../hooks/useAssets.js'
import AssetRegisterTop from '../components/AssetRegisterTop.jsx'
import AssetLibraryCard from '../components/AssetLibraryCard.jsx'
import AssetPreviewModal from '../components/AssetPreviewModal.jsx'
import AssetQuoteModal from '../components/AssetQuoteModal.jsx'

export default function Assets({ pid, now }) {
  const lib = useAssets({ pid, now })
  return (
    <div className="page lib-page">
      <AssetRegisterTop {...lib} />
      <AssetLibraryCard {...lib} pid={pid} />
      {lib.preview && <AssetPreviewModal {...lib} />}
      {lib.quoteOpen && <AssetQuoteModal {...lib} />}
    </div>
  )
}
