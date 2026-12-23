# 觅映 Miseva · AI 短剧影视创作台

> **觅映（Miseva）** —— 从剧本、分镜、角色场景素材，到图片、视频、画布与成片的一站式 AI 创作台。
> 名字取自电影导演术语 *mise-en-scène*（场面调度）：把文字、镜头与素材调到同一个台面上。

## 功能

- **项目 / 剧本**：导入小说或剧本、AI 剧本医生、分集拆分、剧本 ↔ 知识库联动、版本历史
- **短剧工作室**：分镜脚本、镜头提示词、角色 / 场景 / 道具资产清单提取与批量出图
- **图片工坊**：文生图 / 图生图 / 多角度 / 局部重绘 / 超分 / 抠图 / 蒙版（本地 ComfyUI 或云端 API）
- **视频工坊**：文生视频 / 图生视频 / 视频拼接 / 配乐 / 音效
- **画布**：节点式创作画布（局部重绘、扩图、多角度、超分、版本快照、并排对比、导出 / 导入）
- **知识库与技能包**：文档检索、专家（Expert）与技能（SKILL.md）挂载
- **AI 对话（Agent）**：带专家、知识库、素材引用的创作助手

界面语言：简体中文。

## 镜像信息（AutoDL）

| 项 | 值 |
|---|---|
| 镜像名称 | `miseva-aistudio` |
| 访问端口 | **6006**（AutoDL 控制台 → 自定义服务 → 6006） |
| 建议 GPU | 显存 ≥ 16GB（已在 RTX 4080 SUPER 24G 验证） |
| 应用目录 | `/opt/aistudio` |
| 用户数据 | `/opt/aistudio/data`（数据库、素材，升级不覆盖） |
| ComfyUI | `/opt/ComfyUI`，端口 `6008` |
| 模型 | AutoDL 公共模型库 `/.autodl-model/data` 的软链接（`deploy/link-models.sh`），不占镜像体积 |
| 进程管理 | `supervisord -c /opt/aistudio/deploy/supervisor.ini`（aistudio / comfyui / local-ai） |

### 启动与检查

```bash
# 启动（实例开机通常已自动启动）
bash /opt/aistudio/deploy/start.sh

# 查看进程
/root/miniconda3/bin/supervisorctl -c /opt/aistudio/deploy/supervisor.ini status

# 冒烟测试
bash /opt/aistudio/deploy/smoke.sh
```

首次使用：

1. 打开 `http://127.0.0.1:6006`（或 AutoDL 自定义服务地址）
2. 进入「接口配置」填入自己的 LLM / 图片 API Key（或直接使用本地 ComfyUI 在本机显卡出图）
3. 新建项目开始创作

## 快速验证（AutoDL 镜像审核）

```bash
/root/miniconda3/bin/python /root/miseva-studio/scripts/simple_check.py
```

全部通过时输出 `RESULT: OK` 且退出码为 0。检查项：Python 版本、核心依赖（fastapi / uvicorn / httpx / PIL / cryptography）、`/opt/aistudio` 与 `/opt/ComfyUI` 目录、应用文件、GPU / torch（WARN）、公共模型软链（WARN）。

仓库里也附了最小单元测试：

```bash
cd /root/miseva-studio/backend && /root/miniconda3/bin/python -m pytest -q
```

## 目录结构

```
├─ backend/           FastAPI 后端（app/、tests/、requirements.txt、pytest.ini）
├─ frontend/          React + Vite 前端（src/、public/、已构建 dist/、package.json）
├─ deploy/            启动脚本、supervisor 配置、模型软链脚本、make_release.py 发布打包
├─ workflows/         ComfyUI 工作流 JSON（workflow-pack）
├─ scripts/           simple_check.py（环境验证）
├─ VERSION            当前版本
└─ LICENSE
```

## 更新与发布

应用内置一键更新（「接口配置 → 应用与更新」，接口 `/api/update/check`、`/api/update/apply`）。

打更新包：

```bash
/root/miniconda3/bin/python /opt/aistudio/deploy/make_release.py   --version 0.2.0 --notes "更新说明"   --base-url https://github.com/miseva-studio/miseva-studio/releases/download/v0.2.0   --out /opt/aistudio/release/0.2.0
```

产物：`aistudio-0.2.0.tgz`（**不含 `data/` 与 `logs/`**，升级不覆盖数据库、素材、口令）与 `update-manifest.json`。

把升级包与 manifest 上传到 GitHub Releases（或任意可公开访问的 HTTPS 空间），用户端在「应用与更新」点「检查更新 → 立即升级」即可。

## 数据与隐私

- 所有项目、素材、设置保存在本机实例的 `/opt/aistudio/data`，不上传作者服务器。
- API Key 仅保存在本机数据库；仓库中不包含任何密钥。

## 许可

[MIT](./LICENSE)
