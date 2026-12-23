import React from 'react'

/* 接口配置 · 10 提醒与自检（仿影核：清单式开关 + 一定会确认的清单 + 接口自检） */
const REMINDER_ROWS = [
  ['billing', '云端计费提醒', '会花钱的操作前确认费用', '云端出片 / 生图 / 配音提交、写作接口改编与逐集生成、批量生成提示词、批量出片、翻译提示词、真实测试'],
  ['workflow', '流程自检提醒', '提交前提示格式、素材与时长问题', '镜头时长超出工作流范围、自定义分辨率、剧本检查有提醒仍拆段、生成格式与素材不匹配（缺首帧 / 尾帧 / 角色卡、绑了但该格式不会发送的素材）'],
  ['prompt', '提示词自检提醒', '导演台的提示词检查提示', '导演台检查提示、提交前的提示词问题列表、正文里写了模型名 / 分辨率 / 帧率等参数的提示'],
  ['changes', '内容改动确认', '批量改内容前确认', '批量套用风格 / 默认参数、重新解析剧本、拆分 / 合并段落、恢复旧段存档、批量审核、覆盖字幕'],
  ['success', '操作成功提醒', '右上角的成功消息', '保存、提交成功等提示（失败和错误一直显示）'],
]
const REMINDER_ALWAYS = [
  '永久删除（素材、成片、项目文件、规则、项目分集）',
  '恢复旧段存档（覆盖当前段落与分镜）',
  '删除检查规则（内置规则可还原，自定义规则删除后不可恢复）',
  '启动 / 停止引擎、升级与回退面板',
  '恢复备份（覆盖本机数据）',
  '缺首帧 / 尾帧 / 角色卡时的「明知仍要出片」确认（强提醒，勾选后放行）',
]

export default function ApiConfigSelfCheck(P) {
  const { rulesSel = {}, runSelfCheck, saveRules, selfCheck, setMsg, setSub } = P
  const rem = { billing: true, workflow: true, prompt: true, changes: true, success: true, ...(rulesSel.reminders || {}) }
  const toggleRem = (key, label, val) => saveRules({ reminders: { ...rem, [key]: val } }, label + (val ? ' 已开' : ' 已关'))
  return (
    <>
      <div className="rem-card">
        <div className="rem-head">
          <b>提醒与自检</b>
          <span className="rem-head-lab">关掉提醒只是不弹窗，实际检查照样做</span>
        </div>
        <div className="rem-grid">
          {REMINDER_ROWS.map(([key, label, what, where]) => (
            <section className="rem-item" key={key}>
              <label className="rem-row">
                <b>{label}</b>
                <input type="checkbox" className="rem-switch" role="switch" aria-label={label} checked={!!rem[key]}
                  onChange={e => toggleRem(key, label, e.target.checked)} />
              </label>
              <div className="rem-purpose">{what}</div>
              <p className="rem-where">{where}</p>
            </section>
          ))}
        </div>
        <div className="rem-always">
          <b>这些一定会确认（不受开关影响）</b>
          <ul>
            {REMINDER_ALWAYS.map((x, i) => <li key={i}>{x}</li>)}
          </ul>
        </div>
        <div className="rem-note">关闭计费提醒后，云端生成会直接提交并可能计费；接口与模型自检照样执行。</div>
      </div>

      <div className="rem-card" style={{ marginTop: 12 }}>
        <div className="rem-head">
          <b>接口自检</b>
          <span className="rem-head-lab">一次性检查当前配置是否可用</span>
        </div>
        <div className="ac-actions">
          <button className="btn primary" onClick={runSelfCheck}>立即自检</button>
          <button className="btn" onClick={() => { if (setSub) setSub('writer') }}>去写作接口 →</button>
          <button className="btn" onClick={() => { if (setSub) setSub('checks') }}>去检查规则 →</button>
        </div>
        {selfCheck && (
          <div className="ac-checkres">
            <div className="hint">自检时间：{selfCheck.at}</div>
            {selfCheck.items.map((it, i) => (
              <div className="ac-checkres-row" key={i}>
                <span className={it.ok ? 'ok' : 'bad'}>{it.ok ? '✓' : '✗'} {it.t}</span>
                <b>{it.v}</b>
              </div>
            ))}
          </div>
        )}
        <div className="rem-sub">其他行为开关</div>
        <div className="rem-extra">
          {[
            ['confirm_resplit', '重新分集前先确认（会覆盖当前项目分集与分镜）'],
            ['warn_no_model', '未配置模型时给出明显提醒'],
            ['self_check_on_start', '启动时自动做一次接口自检（结果仅提示）'],
          ].map(([k, label]) => (
            <label key={k} className="ac-checkrow">
              <input type="checkbox" checked={k === 'self_check_on_start' ? !!rulesSel[k] : rulesSel[k] !== false}
                onChange={e => saveRules({ [k]: e.target.checked }, '提醒设置已更新')} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </div>
    </>
  )
}
