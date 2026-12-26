import React, { useEffect, useRef, useState } from 'react'
import { get } from '../api.js'
import ProviderManager from '../components/ProviderManager.jsx'
import RulesPanel from '../components/RulesPanel.jsx'
import PresetsPanel from '../components/PresetsPanel.jsx'
import ChecksPanel from '../components/ChecksPanel.jsx'
import ImagePanel from '../components/ImagePanel.jsx'
import VideoPanel from '../components/VideoPanel.jsx'
import ApiConfigOverview from '../components/ApiConfigOverview.jsx'
import ApiConfigWriter from '../components/ApiConfigWriter.jsx'
import ApiConfigAgent from '../components/ApiConfigAgent.jsx'
import ApiConfigSelfCheck from '../components/ApiConfigSelfCheck.jsx'
import ApiConfigAudio from '../components/ApiConfigAudio.jsx'
import ApiConfigLocal from '../components/ApiConfigLocal.jsx'
import ApiConfigApp from '../components/ApiConfigApp.jsx'
import ServicesRegistry from '../components/ServicesRegistry.jsx'
import BudgetPanel from '../components/BudgetPanel.jsx'
import MaintenancePanel from '../components/MaintenancePanel.jsx'
import WebSearchPanel from '../components/WebSearchPanel.jsx'
import useApiConfig from '../hooks/useApiConfig.js'

const NAV = [
  ['top', '// 现状'],
  ['overview', '01', '总览'],
  ['services', '00', '服务注册表'],
  ['top', '// 出片必备'],
  ['agent', '02', 'AGENT 模式通用接口'],
  ['writer', '03', '写作与分镜'],
  ['image', '04', '图片生成与编辑'],
  ['video', '05', '视频生成'],
  ['audio', '06', '音频与配乐'],
  ['top', '// 规则与预设'],
  ['rules', '07', '内置写作与优化规则'],
  ['presets', '08', '预设库'],
  ['checks', '09', '检查规则'],
  ['selfcheck', '10', '提醒与自检'],
  ['top', '// 连接与账户'],
  ['providers', '11', '模型服务商与密钥'],
  ['local', '12', '本机服务与路径'],
  ['app', '13', '应用与更新'],
  ['budget', '14', '预算与费用'],
  ['maintenance', '15', '备份 · 回滚 · 清理'],
  ['websearch', '16', '联网搜索'],
]

const PAGE_META = {
  overview: ['01', '总览', '能力一览 · 缺什么点进去修'],
  services: ['00', '服务注册表', '本机 / 在线服务一目了然：guides / fields / limits / 状态与用途映射（只读，密钥零回显）'],
  agent: ['02', 'AGENT 模式通用接口', '所有 Agent / 助手 / 剧本医生 / 短剧助手统一且只能调用此接口（仅 API 模型）'],
  writer: ['03', '写作与分镜', '默认写作接口、按用途单独指定、服务商与密钥'],
  image: ['04', '图片生成与编辑', '本机工作流与热门图片 API：即梦 Seedream 5.5、通义千问图像、GPT-Image 等'],
  video: ['05', '视频生成', '视频工作流可用情况'],
  audio: ['06', '音频与配乐', '音乐、音效工作流可用情况'],
  providers: ['11', '模型服务商与密钥', '所有已保存的 OpenAI 兼容接口'],
  local: ['12', '本机服务与路径', 'ComfyUI 地址、学术加速、引擎控制'],
  app: ['13', '应用与更新', '应用名称、版本、更新清单'],
  budget: ['14', '预算与费用', '本地估算台账 · 月/日预算上限 · 云端提交闸门'],
  maintenance: ['15', '备份 · 回滚 · 清理', '数据自动备份与恢复 · 升级前快照一键回滚 · 存储空间清理'],
  websearch: ['16', '联网搜索', '搜索引擎配置（必应 RSS / Tavily / 博查 / Serper / SearXNG / 自定义）· SSRF 防护'],
  rules: ['07', '内置写作与优化规则', '内置规则全文：搜索 / 分类 / 展开查看 / 复制 / 编辑'],
  presets: ['08', '预设库', '画风与内容模板 · 写法配方库 · 自定义预设与导入'],
  checks: ['09', '检查规则', '机检条目：查看 / 修改 / 新增 / 删除'],
  selfcheck: ['10', '提醒与自检', '弹窗开关 · 关提醒不关硬校验'],
}

export default function ApiConfig({ settings, reloadSettings, project, query }) {
  const [sub, setSub] = useState('overview')
  const mainRef = useRef(null)
  useEffect(() => { mainRef.current?.scrollTo({ top: 0 }) }, [sub])
  // 支持 #/settings?tab=image 直达指定子页（如模型面板「＋ 添加模型」）
  useEffect(() => {
    const t = new URLSearchParams(query || '').get('tab')
    if (t && NAV.some(n => n[0] === t && n.length >= 2)) setSub(t)
  }, [query])

  const cfg = useApiConfig({ settings, reloadSettings })
  const {
    providers, reloadProviders, sys, loadSys, wfs, upd, setUpd, msg, setMsg,
    comfy, setComfy, localUrl, setLocalUrl, app, imgSel, setImgSel, chatSel, setChatSel, purposesSel, setPurposesSel,
    agentSel, setAgentSel, rulesSel, setRulesSel, presetForm, setPresetForm, selfCheck, localAi, setLocalAi,
    videoIf, setVideoIf, videoWf, setVideoWf, videoInterp, setVideoInterp, videoInterpX, setVideoInterpX,
    videoBackup, setVideoBackup, videoFailSwitch, setVideoFailSwitch, rulesQ, setRulesQ, rulesCat, setRulesCat,
    rulesOpen, setRulesOpen, rulesOpenAll, setRulesOpenAll, presetQ, setPresetQ, presetCat, setPresetCat,
    presetView, setPresetView, presetCustomOpen, setPresetCustomOpen, showPresetForm, setShowPresetForm, presetTip, setPresetTip,
    checkQ, setCheckQ, checkCat, setCheckCat, showCheckForm, setShowCheckForm, newCheck, setNewCheck,
    writerTest, setWriterTest, saveRules, runSelfCheck, saveSetting, activeLlm, activeImg, llmP, imgP, comfyOn,
    vWfs, aWfs, writerOk, abilities, must, mustOk, modelOpts,
  } = cfg
  const pageMeta = PAGE_META[sub] || PAGE_META.overview

  const rulesP = { msg, rulesCat, rulesOpen, rulesOpenAll, rulesQ, rulesSel, saveRules, setRulesCat, setRulesOpen, setRulesOpenAll, setRulesQ, setRulesSel, settings, setMsg, setSub }
  const presetsP = { msg, presetCat, presetCustomOpen, presetForm, presetQ, presetTip, presetView, project, rulesSel, saveRules, setMsg, setPresetCat, setPresetCustomOpen, setPresetForm, setPresetQ, setPresetTip, setPresetView, setShowPresetForm, settings, showPresetForm, setSub }
  const checksP = { checkCat, checkQ, msg, newCheck, rulesSel, saveRules, setCheckCat, setCheckQ, setMsg, setNewCheck, setRulesSel, setShowCheckForm, settings, showCheckForm }
  const imageP = { activeImg, comfy, comfyOn, imgP, imgSel, loadSys, modelOpts, msg, providers, reloadProviders, reloadSettings, saveSetting, setComfy, setImgSel, setMsg, settings, sys, wfs }
  const videoP = { get, msg, providers, reloadProviders, reloadSettings, saveSetting, setMsg, setSub, setVideoBackup, setVideoFailSwitch, setVideoIf, setVideoInterp, setVideoInterpX, setVideoWf, settings, sys, vWfs, videoBackup, videoFailSwitch, videoIf, videoInterp, videoInterpX, videoWf }

  return (
    <div className="page ac-page">
      <aside className="ac-nav">
        {NAV.map((it, i) => it[0] === 'top'
          ? <div className="ac-nav-title" key={i}>{it[1]}</div>
          : <div key={it[0]} className={'ac-nav-item' + (sub === it[0] ? ' active' : '')} onClick={() => { setSub(it[0]); setMsg('') }}>
              <span className="ac-num">{it[1]}</span>{it[2]}
            </div>
        )}
      </aside>

      <section className="ac-main" ref={mainRef}>
        <header className="ac-head">
          <div className="ac-head-num">// {pageMeta[0]}</div>
          <div><h1>{pageMeta[1]}</h1><p>{pageMeta[2]}</p></div>
        </header>

        {sub === 'overview' && (
          <ApiConfigOverview {...{ comfyOn, localAi, setLocalAi, must, mustOk, msg, setMsg, setSub, sys, wfs, abilities }} />
        )}
        {sub === 'services' && <ServicesRegistry onGoto={(t) => { setSub(t); setMsg('') }} />}
        {sub === 'writer' && (
          <ApiConfigWriter {...{ activeLlm, chatSel, setChatSel, llmP, modelOpts, providers, purposesSel, reloadProviders, reloadSettings, saveSetting, setPurposesSel, setSub, settings, writerOk, writerTest, setWriterTest, setMsg }} />
        )}
        {sub === 'providers' && (
          <div className="ac-section">
            <h3>模型服务商与密钥</h3>
            <ProviderManager providers={providers} reloadProviders={reloadProviders} settings={settings} reloadSettings={reloadSettings} mode="llm" />
          </div>
        )}
        {sub === 'agent' && (
          <ApiConfigAgent {...{ agentSel, setAgentSel, modelOpts, msg, providers, reloadProviders, reloadSettings, saveSetting, setMsg, setSub, settings }} />
        )}
        {sub === 'rules' && <RulesPanel {...rulesP} />}
        {sub === 'presets' && <PresetsPanel {...presetsP} />}
        {sub === 'checks' && <ChecksPanel {...checksP} />}
        {sub === 'selfcheck' && <ApiConfigSelfCheck {...{ rulesSel, runSelfCheck, saveRules, selfCheck, setMsg, setSub }} />}
        {sub === 'image' && <ImagePanel {...imageP} />}
        {sub === 'video' && <VideoPanel {...videoP} />}
        {sub === 'audio' && <ApiConfigAudio {...{ aWfs }} />}
        {sub === 'local' && <ApiConfigLocal {...{ loadSys, localUrl, msg, saveSetting, setLocalUrl, settings, sys }} />}
        {sub === 'app' && <ApiConfigApp {...{ app, msg, setUpd, upd }} />}
        {sub === 'budget' && <BudgetPanel />}
        {sub === 'maintenance' && <MaintenancePanel />}
        {sub === 'websearch' && <WebSearchPanel />}
      </section>
    </div>
  )
}
