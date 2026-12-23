"""导演台模型目录：扫描本机 ComfyUI 模型、显卡探测、按模式生成可选清单。"""
import json
import os
import re
import struct
import subprocess
import time

from . import db

COMFY_MODELS = os.environ.get("COMFY_MODELS", "/opt/ComfyUI/models")
_CACHE = {"ts": 0.0, "data": None}
_TTL = 15.0

_MODEL_RE = re.compile(r"(minimax|h3|hybrid|ref2va|fl2va|fasth3)", re.I)
_MODEL_EXCLUDE_RE = re.compile(r"(h3[_-]?image|p-h3-image|upscal|vae|audio|music)", re.I)
_ENCODER_RE = re.compile(r"qwen3vl.*(minimax.*h3|h3)|minimax.*h3.*qwen3vl", re.I)
_LORA_RE = re.compile(r"(minimax.*h3|h3.*minimax|minimax.*turbo|h3[_-]|h3lora)", re.I)
_LORA_EXCLUDE_RE = re.compile(r"(h3[_-]?image|p-h3-image|prompt[-_]?rewriter)", re.I)


def _basename(name):
    return str(name or "").replace("\\", "/").split("/")[-1]


def _quant_of(name):
    n = str(name or "").lower()
    if re.search(r"nvfp4.*int8|int8.*nvfp4", n):
        return "nvfp4_int8"
    if "nvfp4" in n:
        return "nvfp4"
    if "w4a8" in n:
        return "w4a8"
    if "fp8" in n:
        return "fp8"
    if "int4" in n:
        return "int4"
    if "int8" in n or "convrot" in n:
        return "int8"
    if "bf16" in n or "fp16" in n:
        return "bf16"
    return ""


def _structure(name):
    n = str(name or "").lower()
    if "pruned" in n or re.search(r"(?:^|[_-])b(?:15|20|25|30)[-_]?49(?:[_.\-]|$)", n):
        return "pruned"
    if "universal" in n or "通用" in str(name or ""):
        return "universal"
    if re.search(r"\.(safetensors)$", n):
        return "full"
    return ""


_HEADER_CACHE = {}


def _read_safetensors_meta(full):
    """只读 safetensors 头部（不加载权重）：判定是否 H3 权重 / LoRA 适配器 / 张量结构。
    结构判定同影核 CineCore：adaln_proj 线性权重输入维 2688=full（完整 AdaLN），8=pruned（剪枝推理版）。"""
    try:
        st = os.stat(full)
    except Exception:
        return {}
    old = _HEADER_CACHE.get(full)
    if old and old[0] == st.st_size and old[1] == st.st_mtime_ns:
        return old[2]
    meta = {}
    try:
        with open(full, "rb") as f:
            raw = f.read(8)
            if len(raw) == 8:
                size = struct.unpack("<Q", raw)[0]
                if 1 < size <= 16 * 1024 * 1024 and size + 8 <= st.st_size:
                    head = json.loads(f.read(size).decode("utf-8", "ignore"))
                    tensors = [(k, v) for k, v in head.items() if k != "__metadata__" and isinstance(v, dict) and isinstance(v.get("shape"), list)]
                    adapter = any(re.search(r"lora_[AB]|lora_(up|down)|adapter", k) for k, _ in tensors)
                    h3 = any(re.search(r"blocks\.\d+\.attn\.(qkv_proj|out_proj)", k) and any(x in (5376, 21504) for x in v["shape"]) for k, v in tensors)
                    dims = [v["shape"][1] for k, v in tensors if re.search(r"adaln_proj.*(?:linear\.weight|lora_A\.weight|lora_down\.weight)$", k) and len(v["shape"]) == 2]
                    if 2688 in dims:
                        structure = "full"
                    elif 8 in dims:
                        structure = "pruned"
                    elif adapter and not any("adaln" in k for k, _ in tensors):
                        structure = "universal"
                    else:
                        structure = ""
                    meta = {"h3": bool(h3), "adapter": bool(adapter), "headerStructure": structure}
    except Exception:
        meta = {}
    _HEADER_CACHE[full] = (st.st_size, st.st_mtime_ns, meta)
    return meta


def _family(name):
    n = str(name or "").lower()
    if "fasth3" in n or "fastvideo" in n or "fasth3" in n:
        return "fasth3"
    if "hybrid" in n:
        return "hybrid"
    if "ref2va" in n or "ref2v" in n:
        return "ref2va"
    if "fl2va" in n or "fl2v" in n:
        return "fl2va"
    return ""


def _tier(kind, name, structure="", quant=""):
    q = quant or _quant_of(name)
    if not q:
        return ""
    if kind == "encoder":
        return q
    st = structure or _structure(name)
    pruned = st == "pruned" or bool(re.search(r"(?:^|[_-])(?:pruned|b(?:15|20|25|30)-49)(?:[_.\-]|$)", str(name or "").lower()))
    return ("pruned_" if pruned else "") + q


def _item(kind, root, folder, rel, name):
    full = os.path.join(root, folder, rel)
    try:
        st = os.stat(full)
        size = st.st_size
        ino = "%s:%s" % (st.st_dev, st.st_ino)
    except Exception:
        size, ino = 0, ""
    base = _basename(rel)
    meta = _read_safetensors_meta(full) if base.lower().endswith(".safetensors") else {}
    structure = _structure(base) if kind in ("model", "lora") else ""
    if kind in ("model", "lora") and meta.get("headerStructure") in ("full", "pruned", "universal"):
        structure = meta["headerStructure"]
    quant = _quant_of(base)
    tier = _tier(kind, base, structure, quant)
    family = _family(base)
    purpose = {
        "model": "视频主模型（%s）" % (family or "通用"),
        "encoder": "文本与视觉条件编码器",
        "lora": "LoRA 适配权重",
        "upscaler": "超分模型",
    }.get(kind, "")
    return {
        "name": rel.replace("\\", "/"),
        "base": base,
        "kind": kind,
        "bytes": size,
        "gb": round(size / 1024 ** 3, 2) if size else None,
        "identity": ino or base,
        "installed": True,
        "structure": structure,
        "quant": quant,
        "tier": tier,
        "family": family,
        "h3": bool(meta.get("h3")),
        "adapter": bool(meta.get("adapter")),
        "purpose": purpose,
    }


def _scan(root, folder, kind, test, exclude=None):
    out = []
    base = os.path.join(root, folder)
    if not os.path.isdir(base):
        return out
    for dirpath, _dirs, files in os.walk(base):
        for fn in files:
            low = fn.lower()
            if not (low.endswith(".safetensors") or (kind == "upscaler" and low.endswith(".pth"))):
                continue
            if not test(fn):
                continue
            if exclude and exclude(fn):
                continue
            rel = os.path.relpath(os.path.join(dirpath, fn), base)
            out.append(_item(kind, root, folder, rel, fn))
    return out


def _gpu_live():
    try:
        r = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=2.5,
        )
        rows = [x.strip() for x in (r.stdout or "").strip().splitlines() if x.strip()]
        if not rows:
            return {"available": False, "name": "无 GPU", "totalGB": 0, "freeGB": 0, "arch": None}
        parts = [p.strip() for p in rows[0].split(",")]
        name = parts[0]
        total = float(parts[1]) / 1024.0
        free = float(parts[2]) / 1024.0
        low = name.lower()
        arch = "blackwell" if re.search(r"rtx\s*(pro\s*)?50|b[12]00|gb[12]00", low) else ("ada" if re.search(r"rtx\s*(pro\s*)?40|4090|4080|4070|4060|l40", low) else ("ampere" if re.search(r"rtx\s*30|3090|3080|3070|3060|a100", low) else "other"))
        return {"available": True, "name": name, "totalGB": round(total, 2), "freeGB": round(free, 2), "arch": arch, "count": len(rows)}
    except Exception:
        return {"available": False, "name": "无 GPU", "totalGB": 0, "freeGB": 0, "arch": None}


def _last_gpu_path():
    return os.path.join(db.DATA_DIR, "gpu-last.json")


def remember_gpu(gpu):
    if not gpu or not gpu.get("available") or not gpu.get("totalGB"):
        return
    try:
        nextv = {"name": gpu.get("name") or "", "totalGB": gpu.get("totalGB"), "arch": gpu.get("arch"), "at": int(time.time())}
        with open(_last_gpu_path(), "w", encoding="utf-8") as f:
            json.dump(nextv, f, ensure_ascii=False)
    except Exception:
        pass


def planning_gpu(live):
    if live and live.get("available") and live.get("totalGB"):
        return {"name": live.get("name"), "totalGB": live.get("totalGB"), "arch": live.get("arch"), "estimated": False}
    try:
        with open(_last_gpu_path(), encoding="utf-8") as f:
            g = json.load(f)
        if g.get("totalGB"):
            return {"name": g.get("name") or "上次开卡显卡", "totalGB": g.get("totalGB"), "arch": g.get("arch"), "estimated": True, "at": g.get("at")}
    except Exception:
        pass
    return None


def _sort_key(x):
    return (-(x.get("bytes") or 0), x.get("name") or "")


# ---------------- 工作流→模式 声明表 + 候选过滤（参考影核 CineCore 机制） ----------------
_DECL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "director_models.json")
_DECL_CACHE = {"ts": 0.0, "data": None}
_GRAPH_CACHE = {}
WIDEN_MODES = {"fl2va", "ref2va", "hybrid", "fasth3"}
FORBID_FASTH3 = {"ref2va", "ref2va_singularity", "hybrid", "vdn", "viggle", "hyperflow_ref2va", "pika_ref2va"}
_HIDDEN_RE = re.compile(r"uncensored|heretic|eros|nsfw|pinkcherry|xueluo|dasiwa|fused_refdelta|feihou|redmix|redcraft|10eros|zealman|nanfeng|darkbeast|cobijada|tyc|remix|mystic", re.I)
_EXPERIMENTAL_RE = re.compile(r"nvfp4|w4a8|int4|gguf", re.I)


def declarations():
    try:
        mt = os.path.getmtime(_DECL_PATH)
    except Exception:
        return {"modes": {}, "workflows": {}}
    if _DECL_CACHE["data"] is not None and _DECL_CACHE["ts"] == mt:
        return _DECL_CACHE["data"]
    try:
        with open(_DECL_PATH, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        data = {"modes": {}, "workflows": {}}
    _DECL_CACHE["ts"] = mt
    _DECL_CACHE["data"] = data
    return data


def _pack_dir():
    from . import workflows as wf_mod
    return wf_mod.PACK_DIR


def _video_entries():
    out = []
    root = _pack_dir()
    try:
        names = sorted(os.listdir(root))
    except Exception:
        return out
    for wid in names:
        ep = os.path.join(root, wid, "entry.json")
        if not os.path.isfile(ep):
            continue
        try:
            with open(ep, encoding="utf-8") as f:
                e = json.load(f)
        except Exception:
            continue
        if e.get("use") == "video":
            out.append((wid, e))
    return out


def _graph_info(wid):
    """读工作流原图：默认主模型/编码器、固定 LoRA 列表。按图文件 mtime 缓存。"""
    path = os.path.join(_pack_dir(), wid, "graph.api.json")
    try:
        mt = os.path.getmtime(path)
    except Exception:
        return {"defaultUnet": "", "defaultClip": "", "loras": []}
    old = _GRAPH_CACHE.get(wid)
    if old and old[0] == mt:
        return old[1]
    info = {"defaultUnet": "", "defaultClip": "", "loras": []}
    try:
        with open(path, encoding="utf-8") as f:
            graph = json.load(f)
        for node in graph.values():
            if not isinstance(node, dict):
                continue
            ct = str(node.get("class_type") or "")
            low = ct.lower()
            ins = node.get("inputs") or {}
            if "unet" in low or "diffusionmodelload" in low or "hyperflow" in low:
                nm = ins.get("unet_name") or ins.get("diffusion_model") or ""
                if isinstance(nm, str) and nm and not info["defaultUnet"]:
                    info["defaultUnet"] = nm
            if "clip" in low:
                nm = ins.get("clip_name") or ins.get("clip_name1") or ""
                if isinstance(nm, str) and nm and not info["defaultClip"]:
                    info["defaultClip"] = nm
            if "lora" in low:
                nm = ins.get("lora_name")
                if isinstance(nm, str) and nm:
                    try:
                        strength = float(ins.get("strength_model", ins.get("strength", 1)))
                    except Exception:
                        strength = None
                    info["loras"].append({"name": nm, "active": (strength != 0) if strength is not None else True, "strength": strength})
    except Exception:
        pass
    _GRAPH_CACHE[wid] = (mt, info)
    return info


def _derive_mode(wid, default_unet):
    low = (str(default_unet or "") + " " + str(wid or "")).lower()
    if "fasth3" in low or "fastvideo" in low:
        return "fasth3"
    if "hyperflow" in low and "ref2va" in low:
        return "hyperflow_ref2va"
    if "hyperflow" in low:
        return "hyperflow_fl2va"
    if "pika" in low and "ref2va" in low:
        return "pika_ref2va"
    if "pika" in low:
        return "pika_fl2va"
    if "singularity" in low:
        return "ref2va_singularity"
    if "hybrid" in low:
        return "hybrid"
    if "ref2va" in low or "ref2v" in low:
        return "ref2va"
    if "fl2va" in low or "fl2v" in low:
        return "fl2va"
    return ""


def _workflow_mode(wid, info, decl):
    wd = (decl.get("workflows") or {}).get(wid) or {}
    mode = wd.get("mode") or _derive_mode(wid, (info or {}).get("defaultUnet"))
    return mode, wd


def _rec_map(entries):
    out = {}
    for e in entries or []:
        if not isinstance(e, dict):
            continue
        f = str(e.get("file") or "").replace("\\", "/").lower()
        if not f:
            continue
        out[f] = e
        out.setdefault(_basename(f), e)
    return out


def _rec_for(it, recs):
    return recs.get(str(it.get("name") or "").lower()) or recs.get(str(it.get("base") or "").lower())


def _widen_family_ok(it, mode):
    fam = it.get("family") or ""
    base = (it.get("base") or "").lower()
    if any(k in base for k in ("singularity", "viggle", "hyperflow")):
        return False
    if mode == "fasth3":
        return fam == "fasth3"
    if mode == "fl2va":
        return fam in ("fl2va", "hybrid") or (fam == "" and bool(it.get("h3")))
    if mode == "ref2va":
        return fam in ("ref2va", "hybrid") or (fam == "" and bool(it.get("h3")))
    if mode == "hybrid":
        return fam in ("hybrid", "ref2va", "fl2va") or (fam == "" and bool(it.get("h3")))
    return False


def _fixed_structures(info, loras):
    by_name, by_base = {}, {}
    for it in loras or []:
        by_name[str(it.get("name") or "").lower()] = it
        by_base[str(it.get("base") or "").lower()] = it
    out = []
    for l in (info or {}).get("loras") or []:
        if not l.get("active"):
            continue
        nm = str(l.get("name") or "").replace("\\", "/").lower()
        it = by_name.get(nm) or by_base.get(_basename(nm))
        if not it:
            full = os.path.join(COMFY_MODELS, "loras", nm)
            meta = _read_safetensors_meta(full) if os.path.isfile(full) else {}
            st = meta.get("headerStructure") or ("pruned" if "pruned" in nm else "")
        else:
            st = it.get("structure") or ""
        if st in ("full", "pruned") and st not in out:
            out.append(st)
    return out


def _options_for(mode, kind, items, decl, default_name="", fixed_structs=None):
    section = (decl.get("modes") or {}).get(mode) or {}
    key = {"model": "models", "encoder": "encoders", "lora": "loras"}.get(kind, "models")
    recs = _rec_map(section.get(key))
    have_section = bool(section)
    preserve = bool(section.get("preserveCurrentOnly"))
    widen = (mode in WIDEN_MODES) and kind != "lora"
    fixed_structs = fixed_structs or []
    out = []
    for it in items:
        name = str(it.get("name") or "")
        base = str(it.get("base") or "")
        cur = bool(default_name) and name == default_name
        rec = _rec_for(it, recs)
        hidden = bool(_HIDDEN_RE.search(base))
        experimental = bool(_EXPERIMENTAL_RE.search(base))
        if preserve and not cur:
            continue
        if not (cur or rec):
            if not have_section:
                if hidden or experimental:
                    continue
            elif not widen:
                continue
            elif kind == "encoder":
                if hidden:
                    continue
            elif kind == "lora":
                if hidden or not (it.get("h3") and it.get("adapter")):
                    continue
            else:
                if hidden or experimental or not _widen_family_ok(it, mode):
                    continue
        tier = "rec" if (cur or rec) else "other"
        compatible = True
        reason = ""
        if rec:
            reason = rec.get("reason") or "该工作流推荐清单内"
        elif cur:
            reason = "工作流默认值，保留作者配置"
        elif kind == "encoder":
            reason = "本机已安装的其他编码器（非推荐清单，建议优先选推荐档）"
        elif kind == "lora":
            reason = "本机已安装的 H3 LoRA（非推荐清单）"
        else:
            reason = "该工作流推荐清单之外：同族已安装文件，仍可选择，建议优先用推荐档"
        if kind == "model":
            st = it.get("structure") or ""
            if fixed_structs and st in ("full", "pruned") and st not in fixed_structs:
                compatible = False
                reason = "不兼容：与此工作流固定 LoRA 结构（%s）不匹配，请选择同结构档位" % "/".join(fixed_structs)
            elif mode in FORBID_FASTH3 and (it.get("family") == "fasth3" or "fasth3" in base.lower() or "fastvideo" in base.lower()):
                compatible = False
                reason = "不兼容：FastH3 仅蒸馏文生/首尾帧，不支持多参考或当前模式"
            elif experimental:
                compatible = False
                reason = "不兼容：NVFP4/W4A8/INT4 等转换/实验格式默认不推荐，请选标准 safetensors 档位"
        if not compatible:
            tier = "other"
        item = dict(it)
        item.update({"tier": tier, "compatible": compatible, "reason": reason, "isDefault": cur})
        if not compatible:
            item["incompatReason"] = reason
        out.append(item)
    out = _dedup_presentation(out)
    out.sort(key=lambda x: (
        0 if x.get("isDefault") else 1,
        0 if x.get("tier") == "rec" else 1,
        0 if x.get("compatible", True) else 1,
        -(x.get("bytes") or 0),
        x.get("name") or "",
    ))
    return out


def _dedup_presentation(items):
    """展示去重：同结构/同量化/同名（如根目录与 minimax/ 双份）只留更合适的一条。"""
    best = {}
    order = []
    for it in items:
        key = (it.get("structure") or "", it.get("quant") or "", str(it.get("base") or "").lower())
        if key not in best:
            best[key] = it
            order.append(key)
            continue
        a, b = best[key], it
        ka = (1 if a.get("isDefault") else 0, 1 if a.get("tier") == "rec" else 0, 1 if str(a.get("name") or "").startswith("minimax/") else 0, -len(str(a.get("name") or "")))
        kb = (1 if b.get("isDefault") else 0, 1 if b.get("tier") == "rec" else 0, 1 if str(b.get("name") or "").startswith("minimax/") else 0, -len(str(b.get("name") or "")))
        if kb > ka:
            best[key] = b
    return [best[k] for k in order]


def _find_model_file(kind, name):
    rel = str(name or "").replace("\\", "/")
    folders = {"model": ["diffusion_models", "unet"], "encoder": ["text_encoders", "clip"], "lora": ["loras"]}.get(kind, [])
    for folder in folders:
        full = os.path.join(COMFY_MODELS, folder, rel)
        if os.path.isfile(full):
            return full
    return ""


def _synthesize_default(kind, name, reason_prefix="工作流原图默认"):
    """把不在扫描目录里的原图默认（如 HyperFlow 的 GGUF、Wan 基座）补成可展示/可上色的默认项。"""
    if not name:
        return None
    full = _find_model_file(kind, name)
    base = _basename(name)
    try:
        size = os.stat(full).st_size if full else 0
    except Exception:
        size = 0
    meta = _read_safetensors_meta(full) if (full and base.lower().endswith(".safetensors")) else {}
    structure = ""
    if kind in ("model", "lora"):
        if meta.get("headerStructure") in ("full", "pruned", "universal"):
            structure = meta["headerStructure"]
        elif re.search(r"pruned", base, re.I):
            structure = "pruned"
        elif re.search(r"universal", base, re.I):
            structure = "universal"
    quant = _quant_of(base)
    family = _family(base)
    purpose = {
        "model": "视频主模型（%s）" % (family or "工作流默认"),
        "encoder": "文本与视觉条件编码器",
        "lora": "LoRA 适配权重",
    }.get(kind, "")
    item = {
        "name": str(name).replace("\\", "/"),
        "base": base,
        "kind": kind,
        "bytes": size,
        "gb": round(size / 1024 ** 3, 2) if size else None,
        "identity": "default:" + str(name),
        "installed": bool(full),
        "structure": structure,
        "quant": quant,
        "tier": "rec",
        "family": family,
        "h3": bool(meta.get("h3")),
        "adapter": bool(meta.get("adapter")),
        "purpose": purpose,
        "compatible": True,
        "isDefault": True,
        "reason": reason_prefix + "（未列入推荐清单，保留原值；可选推荐档替代）",
    }
    return item


def _ensure_default_option(lst, kind, default_name):
    if not default_name:
        return lst
    for x in lst:
        if x.get("name") == default_name:
            x["isDefault"] = True
            x["tier"] = "rec"
            return lst
    item = _synthesize_default(kind, default_name)
    if item:
        return [item] + list(lst)
    return lst


_GRAPH_JSON_CACHE = {}


def _graph_cached(wid):
    path = os.path.join(_pack_dir(), wid, "graph.api.json")
    try:
        mt = os.path.getmtime(path)
    except Exception:
        return {}
    old = _GRAPH_JSON_CACHE.get(wid)
    if old and old[0] == mt:
        return old[1]
    try:
        with open(path, encoding="utf-8") as f:
            g = json.load(f)
    except Exception:
        g = {}
    _GRAPH_JSON_CACHE[wid] = (mt, g)
    return g


def _graph_input(g, target):
    try:
        nid, field = str(target).split(":", 1)
        node = (g or {}).get(nid) or {}
        return (node.get("inputs") or {}).get(field)
    except Exception:
        return None


def _tidy_num(v):
    if isinstance(v, float):
        return round(v, 6)
    return v


def _resolution_spec(wid, decl):
    """工作流分辨率参数：是否带 ResolutionSelector / 二采倍率或低清比例 / 专属附加参数。"""
    graph = _graph_cached(wid)
    defaults = decl.get("resolutionDefaults") or {}
    wd = (decl.get("workflows") or {}).get(wid) or {}
    rd = wd.get("resolution") or {}
    res_node = {"id": "", "megapixels": None, "aspect_ratio": "", "multiple": 32}
    for nid, n in (graph or {}).items():
        if isinstance(n, dict) and "ResolutionSelector" in str(n.get("class_type") or ""):
            ins = n.get("inputs") or {}
            res_node = {
                "id": str(nid),
                "megapixels": ins.get("megapixels"),
                "aspect_ratio": ins.get("aspect_ratio") or "",
                "multiple": ins.get("multiple") or 32,
            }
            break
    chain = rd.get("chain")
    if isinstance(chain, dict):
        chain = dict(chain)
        cur = _graph_input(graph, chain.get("target"))
        chain["value"] = _tidy_num(cur) if cur is not None else _tidy_num(chain.get("default"))
    extras = []
    for ex in rd.get("extras") or []:
        if not isinstance(ex, dict):
            continue
        e2 = dict(ex)
        cur = _graph_input(graph, e2.get("target"))
        e2["value"] = _tidy_num(cur) if cur is not None else _tidy_num(e2.get("default"))
        extras.append(e2)
    return {
        "supported": bool(res_node["id"]),
        "resNode": res_node["id"],
        "megapixels": res_node["megapixels"],
        "aspectRatio": res_node["aspect_ratio"],
        "multiple": res_node["multiple"],
        "tiers": defaults.get("tiers") or [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.98, 1, 1.2, 1.5, 1.8, 2, 2.5],
        "safeLoad32": defaults.get("safeLoad32") or 16,
        "tightLoad32": defaults.get("tightLoad32") or 22.5,
        "chain": chain,
        "extras": extras,
    }


_ASPECT_ENUM = {
    "16:9": "16:9 (Widescreen)", "9:16": "9:16 (Portrait Widescreen)", "1:1": "1:1 (Square)",
    "4:3": "4:3 (Standard)", "3:4": "3:4 (Portrait Standard)",
}


def resolution_overrides(wid, params):
    """导演台参数 -> 工作流图节点覆盖：分辨率像素量 / 画幅 / 二采倍率 / 低清比例 / 低清步数等。"""
    if not wid:
        return []
    wm = (build_catalog().get("workflowModels") or {}).get(wid) or {}
    spec = wm.get("resolution") or {}
    out = []
    res = str(params.get("resolution") or "").strip()
    try:
        mp = float(res) if res and not re.search(r"[×x]", res, re.I) else None
    except Exception:
        mp = None
    if spec.get("supported") and mp is not None:
        out.append({"target": "%s:megapixels" % spec.get("resNode"), "value": mp})
        ratio = str(params.get("ratio") or "16:9")
        enum = _ASPECT_ENUM.get(ratio)
        try:
            from . import workflows as wf_mod
            e, _g = wf_mod.load_entry(wid)
            enum = ((e or {}).get("aspects") or {}).get(ratio) or enum
        except Exception:
            pass
        if enum:
            out.append({"target": "%s:aspect_ratio" % spec.get("resNode"), "value": enum})
    chain = spec.get("chain") or {}
    if chain:
        key = "finalScale" if chain.get("kind") == "scale" else "lowresScale"
        val = params.get(key)
        if val in (None, ""):
            val = chain.get("value")
        if val in (None, ""):
            val = chain.get("default")
        try:
            if val not in (None, ""):
                out.append({"target": chain.get("target"), "value": float(val)})
        except Exception:
            pass
    for ex in spec.get("extras") or []:
        target = ex.get("target")
        val = params.get(ex.get("param"))
        if val in (None, ""):
            val = ex.get("value")
        if val in (None, ""):
            val = ex.get("default")
        if val in (None, "") or not target:
            continue
        if any(k in str(target) for k in ("steps", "transition_step")):
            try:
                f = float(val)
                val = int(f) if f == int(f) else f
            except Exception:
                continue
        else:
            val = str(val)
        out.append({"target": target, "value": val})
    lora_sets = params.get("loraSets")
    if isinstance(lora_sets, dict) and lora_sets:
        valid = {}
        for row in wm.get("loraStages") or []:
            if row.get("target"):
                valid[row["target"]] = "file"
            if row.get("strengthTarget"):
                valid[row["strengthTarget"]] = "strength"
        for t, v in lora_sets.items():
            kind = valid.get(t)
            if not kind:
                continue
            if kind == "strength":
                try:
                    val = round(float(v), 4)
                except Exception:
                    continue
            else:
                val = "None" if v in (None, "", "None") else str(v)
            out.append({"target": t, "value": val})
    return out


def _lora_stage_spec(wid):
    """按工作流实际采样链分组 LoRA 节点（公共前置 / 一采 / 二采 / 采样 N 链），供导演台 LoRA 设置弹窗使用。"""
    from functools import cmp_to_key
    g = _graph_cached(wid)
    if not g:
        return []
    entries = [(nid, n) for nid, n in g.items() if isinstance(n, dict) and isinstance(n.get("inputs"), dict)]
    passes = [(nid, n) for nid, n in entries if re.search(r"Sampler", str(n.get("class_type") or "")) and any(k in (n.get("inputs") or {}) for k in ("latent_image", "samples", "latent"))]

    def _ancestors(nid):
        seen = set()

        def visit(x):
            if x in seen:
                return
            seen.add(x)
            for v in ((g.get(x) or {}).get("inputs") or {}).values():
                if isinstance(v, list) and len(v) == 2 and str(v[0]) in g:
                    visit(str(v[0]))

        visit(nid)
        return seen

    anc = {nid: _ancestors(nid) for nid, _ in passes}

    def _cmp(a, b):
        if b[0] in anc[a[0]]:
            return 1
        if a[0] in anc[b[0]]:
            return -1
        return 0

    passes = sorted(passes, key=cmp_to_key(_cmp))
    chains = []
    for pid, pn in passes:
        found, seen = [], set()

        def visit(link):
            if not isinstance(link, list) or not link:
                return
            k = str(link[0])
            if k in seen or k not in g:
                return
            seen.add(k)
            node = g[k]
            for key, v in (node.get("inputs") or {}).items():
                if re.match(r"^(model(?:_\w+|\d+)?|guider)$", key, re.I):
                    visit(v)
            if "lora" in str(node.get("class_type") or "").lower():
                found.append(k)

        for key, v in (pn.get("inputs") or {}).items():
            if re.match(r"^(model|guider)$", key, re.I):
                visit(v)
        chains.append({"id": pid, "nodes": found})
    stages = {}
    for nid, n in entries:
        ct = str(n.get("class_type") or "")
        if "lora" not in ct.lower():
            continue
        used = [i for i, c in enumerate(chains) if nid in c["nodes"]]
        common = len(chains) > 1 and len(used) == len(chains)
        if common:
            group, desc, order = "公共前置 LoRA", "这些权重同时作用于各个采样阶段。", 0
        elif len(used) == 1:
            if len(chains) == 1:
                group = "采样 LoRA 链"
            elif len(chains) == 2:
                group = "一采 LoRA 链" if used[0] == 0 else "二采 LoRA 链"
            else:
                group = "采样 %d LoRA 链" % (used[0] + 1)
            desc = "只作用于第%s次采样；文件和强度可以分别设置。" % "、".join(str(i + 1) for i in used)
            order = used[0] + 1
        elif used:
            group = "阶段 %s 共用 LoRA" % "、".join(str(i + 1) for i in used)
            desc = "作用于第%s次采样；文件和强度可以分别设置。" % "、".join(str(i + 1) for i in used)
            order = used[0] + 1
        else:
            group, desc, order = "其他 LoRA 节点", "未在可识别的模型链中找到；请核对工作流连接。", 100
        ci = max([0] + [c["nodes"].index(nid) for c in chains if nid in c["nodes"]])
        stages[nid] = {"group": group, "description": desc, "order": order, "chainIndex": ci}
    rows = []
    for nid, n in entries:
        if nid not in stages:
            continue
        ins = n.get("inputs") or {}
        st = stages[nid]
        meta = n.get("_meta") if isinstance(n.get("_meta"), dict) else {}
        node_title = str(n.get("title") or meta.get("title") or "")
        slots = []
        if isinstance(ins.get("lora_name"), str):
            sk = "strength_model" if "strength_model" in ins else ("strength" if "strength" in ins else "")
            slots.append({"fileKey": "lora_name", "strengthKey": sk, "slot": 0})
        for k in list(ins.keys()):
            m = re.match(r"^lora_(\d+)$", str(k))
            if m and isinstance(ins.get(k), str):
                sk = "strength_" + m.group(1) if ("strength_" + m.group(1)) in ins else ""
                slots.append({"fileKey": k, "strengthKey": sk, "slot": int(m.group(1))})
        for sl in slots:
            fv = str(ins.get(sl["fileKey"]) or "")
            sv = ins.get(sl["strengthKey"]) if sl["strengthKey"] else None
            try:
                strength = round(float(sv), 4) if sv is not None else None
            except Exception:
                strength = sv
            rows.append({
                "target": "%s:%s" % (nid, sl["fileKey"]),
                "strengthTarget": ("%s:%s" % (nid, sl["strengthKey"])) if sl["strengthKey"] else "",
                "slot": sl["slot"],
                "file": "" if fv in ("None", "") else fv,
                "none": fv in ("None", ""),
                "optional": bool(re.match(r"^lora_\d+$", sl["fileKey"])),
                "strength": strength,
                "node": nid,
                "nodeTitle": node_title,
                "group": st["group"],
                "description": st["description"],
                "order": st["order"],
                "chainIndex": st["chainIndex"],
            })
    rows.sort(key=lambda r: (r["order"], r["chainIndex"], r["node"], r["slot"]))
    return rows


def _build_workflow_models(models, encoders, loras):
    decl = declarations()
    lora_by_name = {str(it.get("name") or "").lower(): it for it in loras or []}
    lora_by_base = {str(it.get("base") or "").lower(): it for it in loras or []}
    out = {}
    for wid, _e in _video_entries():
        info = _graph_info(wid)
        mode, wd = _workflow_mode(wid, info, decl)
        fixed = _fixed_structures(info, loras)
        notes = list(wd.get("notes") or [])
        section = (decl.get("modes") or {}).get(mode) or {}
        for n in section.get("notes") or []:
            if n not in notes:
                notes.append(n)
        lora_rows = []
        for l in info.get("loras") or []:
            nm = str(l.get("name") or "")
            base = _basename(nm)
            it = lora_by_name.get(nm.replace("\\", "/").lower()) or lora_by_base.get(base.lower())
            lora_rows.append({
                "name": nm,
                "base": base,
                "installed": bool(it),
                "structure": (it or {}).get("structure") or "",
                "strength": l.get("strength"),
                "active": bool(l.get("active")),
            })
        out[wid] = {
            "mode": mode,
            "notes": notes,
            "defaultUnet": info.get("defaultUnet") or "",
            "defaultClip": info.get("defaultClip") or "",
            "fixedStructures": fixed,
            "loras": lora_rows,
            "loraCount": len(lora_rows),
            "resolution": _resolution_spec(wid, decl),
            "loraStages": _lora_stage_spec(wid),
            "models": _ensure_default_option(_options_for(mode, "model", models, decl, info.get("defaultUnet") or "", fixed), "model", info.get("defaultUnet") or ""),
            "encoders": _ensure_default_option(_options_for(mode, "encoder", encoders, decl, info.get("defaultClip") or "", fixed), "encoder", info.get("defaultClip") or ""),
        }
    return out


def build_catalog():
    now = time.time()
    if _CACHE["data"] is not None and now - _CACHE["ts"] < _TTL:
        return _CACHE["data"]
    models = sorted(_scan(COMFY_MODELS, "diffusion_models", "model", lambda n: bool(_MODEL_RE.search(n)), lambda n: bool(_MODEL_EXCLUDE_RE.search(n))), key=_sort_key)
    encoders = sorted(_scan(COMFY_MODELS, "text_encoders", "encoder", lambda n: bool(_ENCODER_RE.search(n))), key=_sort_key)
    loras = sorted(_scan(COMFY_MODELS, "loras", "lora", lambda n: bool(_LORA_RE.search(n)), lambda n: bool(_LORA_EXCLUDE_RE.search(n))), key=_sort_key)
    upscalers = sorted(_scan(COMFY_MODELS, "upscale_models", "upscaler", lambda n: re.search(r"(ultrasharp|realesrgan|esrgan|nmkd|remacri|superscale)", n, re.I) is not None), key=lambda x: x.get("name") or "")
    live = _gpu_live()
    remember_gpu(live)
    plan = planning_gpu(live)
    decl = declarations()
    display = {}
    for mode, section in (decl.get("modes") or {}).items():
        if not isinstance(section, dict):
            continue
        display[mode] = {
            "models": _options_for(mode, "model", models, decl),
            "encoders": _options_for(mode, "encoder", encoders, decl),
            "loras": _options_for(mode, "lora", loras, decl),
        }
    for mode in ("fl2va", "ref2va", "fasth3"):
        display.setdefault(mode, {"models": [], "encoders": [], "loras": []})
    data = {
        "models": models,
        "encoders": encoders,
        "loras": loras[:400],
        "upscalers": upscalers[:100],
        "displayCatalog": display,
        "gpu": live,
        "gpuPlan": plan,
        "scannedAt": int(now),
    }
    data["workflowModels"] = _build_workflow_models(models, encoders, loras)
    _CACHE["data"] = data
    _CACHE["ts"] = now
    return data


def workflow_models():
    """每个视频工作流解析出的模式与主模型/编码器候选。"""
    return build_catalog().get("workflowModels") or {}


def video_workflows():
    """工作流包中可做视频生成的条目（轻量摘要，不触发 ComfyUI 节点检测）。"""
    decl = declarations()
    out = []
    for wid, e in _video_entries():
        info = _graph_info(wid)
        mode, wd = _workflow_mode(wid, info, decl)
        cat = e.get("catalog") or {}
        notes = list(wd.get("notes") or [])
        for n in ((decl.get("modes") or {}).get(mode) or {}).get("notes") or []:
            if n not in notes:
                notes.append(n)
        out.append({
            "id": e.get("id") or wid,
            "name": e.get("name") or wid,
            "category": e.get("category") or "",
            "mode": mode,
            "defaultUnet": info.get("defaultUnet") or "",
            "defaultClip": info.get("defaultClip") or "",
            "modelNotes": notes,
            "desc": cat.get("desc") or cat.get("sourceLine") or "",
            "durationMin": e.get("durationMin"),
            "durationMax": e.get("durationMax"),
            "aspects": list((e.get("aspects") or {}).keys()),
            "required": e.get("required") or {},
            "referenceInputs": e.get("referenceInputs") or {},
            "projectOutput": bool(e.get("projectOutput")),
            "frameMode": e.get("frameMode") or "",
        })
    return out
