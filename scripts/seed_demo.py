# -*- coding: utf-8 -*-
"""为线上实例创建两个测试项目（持久保留）：
  1) 测试项目 · 雨夜重逢（短剧）：4 段镜头 + 3 段成片 take + 图片/音频素材 + 变体资产（可测导演台/交付中心/审计/门禁/自动接尾帧/资产洞察/后期推导）
  2) 测试项目 · MV 雨夜独白：36s 示例歌曲 + 3 个音乐段落（可测 MV 工作室 → 导演台/出片/交付导出）
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
from urllib.parse import quote as _urlq

sys.path.insert(0, "/opt/aistudio/backend")
from app import config as cfg, db  # noqa: E402
from app import mv as mvmod  # noqa: E402

from PIL import Image, ImageDraw  # noqa: E402

BASE = "http://127.0.0.1:6006"
ASSET_DIR = cfg.ASSET_DIR
FFMPEG = "/usr/bin/ffmpeg"


def api(path, method="GET", data=None):
    req = urllib.request.Request(BASE + path, method=method,
                                 data=None if data is None else json.dumps(data).encode(),
                                 headers={"Content-Type": "application/json"} if data is not None else {})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read() or b"{}")


def mk_img(rel, color, lines):
    full = os.path.join(ASSET_DIR, rel)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    im = Image.new("RGB", (640, 360), color)
    dr = ImageDraw.Draw(im)
    y = 120
    for i, ln in enumerate(lines):
        try:
            dr.text((40, y), ln, fill=(255, 255, 255))
        except Exception:
            pass
        y += 28
    im.save(full, "PNG")
    return rel


def add_asset(pid, kind, name, rel, prompt, meta=None, created=None):
    aid = db.uid()
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (aid, pid, kind, name, rel, prompt or "", json.dumps(meta or {}, ensure_ascii=False), created or db.now()))
    return aid


def mk_video(rel, dur, color, freq):
    full = os.path.join(ASSET_DIR, rel)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    if isinstance(color, (tuple, list)):
        color = "#%02x%02x%02x" % (color[0], color[1], color[2])
    if os.path.isfile(full) and os.path.getsize(full) > 5000:
        return rel
    subprocess.run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "color=c=%s:s=640x360:d=%s:r=24" % (color, dur),
                    "-f", "lavfi", "-i", "sine=frequency=%d:duration=%s" % (freq, dur),
                    "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", full],
                   timeout=120, check=True)
    return rel


def mk_audio(rel, dur, freqs=(220, 330)):
    full = os.path.join(ASSET_DIR, rel)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    if os.path.isfile(full) and os.path.getsize(full) > 5000:
        return rel
    args = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error"]
    for f in freqs:
        args += ["-f", "lavfi", "-i", "sine=frequency=%d:duration=%s" % (f, dur)]
    if len(freqs) > 1:
        args += ["-filter_complex", "[0:a][1:a]amix=inputs=%d:duration=first[a]" % len(freqs), "-map", "[a]"]
    args += ["-c:a", "pcm_s16le", full]
    subprocess.run(args, timeout=180, check=True)
    return rel


def new_take(pid, sid, no, rel, dur, chosen, prompt):
    t = db.now()
    aid = add_asset(pid, "video", "成片 · 片段%d 第%d版" % (no[0], no[1]), rel, prompt, {"kind": "take", "shot_id": sid})
    tid = db.uid()
    db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,asset_id,file,url,source,duration,status,chosen,starred,shelved,params,prompt,seed,task_id,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (tid, sid, pid, no[1], aid, rel, "/media/" + rel, "local", float(dur), "done", 1 if chosen else 0, 0, 0,
                "{}", prompt or "", 1000 + no[1], "", "", t, t))
    return tid


def main():
    # 已存在同名测试项目则不重复创建
    exists = db.one("SELECT id FROM projects WHERE name LIKE '测试项目 ·%'")
    if exists:
        # 清掉旧的测试项目再重建（方便反复执行）
        for p in (db.query("SELECT id, name FROM projects WHERE name LIKE '测试项目 ·%'") or []):
            api("/api/projects/%s?confirm_name=%s" % (p["id"], _urlq(p["name"])), "DELETE")
        print("removed old test projects")

    now = db.now()
    # ============ 项目 1：短剧 ============
    pname = "测试项目 · 雨夜重逢（短剧）"
    pid = db.uid()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (pid, pname, "演示项目：4 段镜头（前 3 段有已采用成片、2 个候选版本；第 4 段待出片），含人物/场景/道具素材、变体资产、配乐音频，可直接测试交付中心、开工门禁、自动接尾帧、资产洞察与后期台。", "", now, now))
    sid = db.uid()
    script_text = ("第1集 · 雨夜重逢\n\n"
                   "雨夜的旧城区街头，霓虹灯在积水路面上拉出倒影。林夏撑着一把旧伞站在公交站牌下，神情疲惫。\n\n"
                   "林夏：（低声）三年了，这条路一点都没变。\n\n"
                   "一辆车驶过，溅起水花。远处，周野从街角走来，手里拿着两杯热咖啡。\n\n"
                   "周野：我就知道你会在这里。\n\n"
                   "两人对视，雨声渐小，镜头缓缓拉远，城市灯火在雨幕中晕开。\n")
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集 · 雨夜重逢", script_text, now, now))
    # 项目大纲
    db.set_setting("outline_" + pid, {
        "summary": "雨夜重逢：林夏与周野在旧城街头重逢，一把旧伞与两杯热咖啡串起三年前的约定。",
        "world": "现代都市，雨夜旧城区街头与街角咖啡馆。",
        "characters": "林夏（女主，黑色风衣，短发，撑旧伞）；周野（男主，深灰大衣，温和）。",
        "plot": "第1集：雨夜街头重逢 → 咖啡馆叙旧 → 约定一起面对旧事。",
    })

    # 素材（图片：人物/变体/场景/道具；音频：配乐）
    lin = add_asset(pid, "CHR", "林夏", mk_img(pid + "/assets/linxia.png", (42, 74, 120), ["LIN XIA", "CHR / main", "black coat, short hair", "old umbrella"]),
                    "black coat, short hair, holding an old umbrella, tired eyes, cinematic portrait", {"adopted": True})
    lin2 = add_asset(pid, "CHR", "林夏 · 变体2", mk_img(pid + "/assets/linxia_v2.png", (120, 62, 86), ["LIN XIA V2", "CHR / variant", "white dress, long hair", "warm smile"]),
                     "white dress, long hair, warm smile, soft side light", {"variantOf": lin})
    street = add_asset(pid, "SCN", "雨夜街头", mk_img(pid + "/assets/street.png", (30, 46, 68), ["RAINY STREET", "SCN", "neon reflections", "wet asphalt"]),
                       "rainy old town street at night, neon reflections on wet asphalt, cinematic blue tone")
    umbrella = add_asset(pid, "PRP", "旧伞", mk_img(pid + "/assets/umbrella.png", (70, 82, 60), ["OLD UMBRELLA", "PRP", "worn black umbrella"]),
                         "a worn black folding umbrella with wooden handle")
    music = add_asset(pid, "audio", "配乐 · 雨夜氛围.wav", mk_audio(pid + "/assets/rain_night.wav", 12, (220, 330)),
                      "雨夜城市氛围配乐：低沉钢琴 + 轻弦乐", {"kind": "music"})

    # 4 段镜头
    prompts = [
        ("雨夜街头 · 林夏独白",
         "subject_definitions: <Subject 1> Lin Xia, a young woman in a black coat holding an old umbrella.\n"
         "summary: Rainy night, Lin Xia waits alone at a bus stop.\n"
         "overall_soundscape: steady rain on the street, distant traffic, wet footsteps\n"
         "non_diegetic_music: slow piano with soft strings, melancholy\n"
         "detailed_description: Medium shot of Lin Xia standing under an old umbrella at a rainy neon street, cold blue reflections on wet asphalt, cinematic lighting, 35mm lens, slow push in, film grain.",
         "雨夜，林夏撑旧伞独自站在公交站牌下，冷蓝霓虹倒影，中景缓慢推进。", "5", "林夏：（低声）三年了，这条路一点都没变。"),
        ("周野走来 · 街角相遇",
         "subject_definitions: <Subject 1> Zhou Ye, a man in a dark grey coat holding two cups of coffee.\n"
         "summary: Zhou Ye walks toward Lin Xia from the street corner.\n"
         "overall_soundscape: rain easing, soft city ambience, car passing by\n"
         "non_diegetic_music: warm piano entering, hopeful\n"
         "detailed_description: Medium wide shot, Zhou Ye walks out from the corner with two cups of coffee, passing cars splash water, Lin Xia turns her head, warm street lights against cold rain, slow tracking shot.",
         "周野拿着两杯热咖啡从街角走来，车辆驶过溅起水花，镜头缓慢跟随。", "5", "周野：我就知道你会在这里。"),
        ("两人对视 · 雨声渐小",
         "subject_definitions: <Subject 1> Lin Xia, <Subject 2> Zhou Ye, holding two cups of coffee at a bus stop.\n"
         "summary: The two look at each other, rain fades.\n"
         "overall_soundscape: gentle rain, quiet street night ambience\n"
         "non_diegetic_music: soft strings swell, emotional release\n"
         "detailed_description: Two-shot close-up, Lin Xia and Zhou Ye facing each other under the umbrella, rain fading, warm light on their faces, shallow depth of field, slow dolly back.",
         "两人在伞下对视，雨声渐小，面庞暖光，镜头缓慢拉远。", "5", "林夏：你……怎么知道我在这？"),
        ("城市远景 · 灯火晕开（待出片）",
         "subject_definitions: <Subject 1> Lin Xia, <Subject 2> Zhou Ye.\n"
         "summary: Wide shot of the city lights blurring behind the couple.\n"
         "overall_soundscape: night city ambience, light rain\n"
         "non_diegetic_music: piano resolution, gentle and warm\n"
         "detailed_description: Wide establishing shot, the couple walking slowly under the umbrella down the neon street, city lights blooming in the rain, drone pull back, cinematic color grade, 24fps.",
         "远景：两人撑着旧伞并肩走入雨夜街道，城市灯火在雨幕中晕开。", "6", "（无对白 · 城市远景）"),
    ]
    shot_ids = []
    take_rels = []
    for i, (title, prompt, pcn, dur, dlg) in enumerate(prompts, start=1):
        shid = db.uid()
        params = {"workflow": "pika-h3-flex-t2v" if i % 2 == 1 else "pika-h3-flex-fl2va",
                  "ratio": "16:9", "resolution": "480p", "duration": dur,
                  "review": "accepted" if i <= 2 else ("pending" if i == 3 else "pending")}
        # 资产卡：1-2 段挂音频（配乐），2 段挂人物+场景，3 段挂场景，4 段留空（好测试接尾帧 / 门禁）
        img_slots = ["", "", "", "", "", "", "", "", ""]
        if i == 2:
            img_slots[0] = lin
            img_slots[1] = street
        elif i == 3:
            img_slots[0] = street
        slots = {"img": img_slots, "aud": [music, "", ""], "vid": ["", "", ""]}
        db.execute("INSERT INTO shots(id,project_id,script_id,segment_id,idx,title,duration,description,dialogue,prompt,prompt_cn,status,params,slots,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (shid, pid, sid, "", i, title, dur, ("%s（%ss）" % (title, dur)), dlg, prompt, pcn, "done" if i <= 3 else "idle",
                    json.dumps(params, ensure_ascii=False), json.dumps(slots, ensure_ascii=False), now))
        shot_ids.append(shid)
        # 成片：前 3 段有，第 1 段两个版本（第 2 版采用）
        if i <= 3:
            if i == 1:
                r1 = mk_video(pid + "/takes/s1_v1.mp4", 4, (0x1f, 0x35, 0x55), 220)
                take_rels.append((shid, (i, 1), r1, 4, False, prompt))
                r2 = mk_video(pid + "/takes/s1_v2.mp4", 4, (0x2f, 0x55, 0x88), 262)
                take_rels.append((shid, (i, 2), r2, 4, True, prompt))
            else:
                rv = mk_video(pid + "/takes/s%d_v1.mp4" % i, 5 if i == 2 else 4, (0x33, 0x2f, 0x55) if i == 2 else (0x22, 0x44, 0x44), 294 + i * 20)
                take_rels.append((shid, (i, 1), rv, 5 if i == 2 else 4, True, prompt))
    # 插入成片 take，并把 chosenTakeId 写进 params
    for shid, no, rel, dur, chosen, prompt in take_rels:
        tid = new_take(pid, shid, no, rel, dur, chosen, prompt)
        if chosen:
            sh = db.one("SELECT params FROM shots WHERE id=?", (shid,))
            pp = json.loads(sh["params"] or "{}")
            pp["chosenTakeId"] = tid
            db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(pp, ensure_ascii=False), shid))
    print("project1:", pid, "shots:", len(shot_ids))

    # ============ 项目 2：MV ============
    song_rel = mk_audio("common/mv_demo/song_rain_monologue.wav", 36, (196, 294, 392))
    song_id = add_asset("", "audio", "示例歌曲 · 雨夜独白（36s）.wav", song_rel, "MV 示例整曲：钢琴 + 弦乐", {"kind": "music"})
    mvres = mvmod.create_mv("", {
        "asset_id": song_id, "name": "测试项目 · MV 雨夜独白",
        "concept": "雨夜独白：失恋后的城市漫步，从孤独到释怀", "style": "电影感真人写实",
        "segments": [{"start": 0, "end": 12}, {"start": 12, "end": 24}, {"start": 24, "end": 36}],
    })
    mpid, msid = mvres["project_id"], mvres["script_id"]
    mv_prompts = [
        "Cinematic night shot of a young woman walking alone down a rainy neon street with an umbrella, cold blue reflections on wet asphalt, slow tracking shot, film grain, 24fps.",
        "Close-up of the woman looking at shop window reflections, raindrops running down the glass, warm shop lights against cold rain, shallow depth of field, gentle handheld.",
        "Wide shot from behind, the woman stops at a bridge railing and opens the umbrella, city lights blooming in the rain, slow drone pull back, emotional release, cinematic color grade.",
    ]
    for j, sh in enumerate((mvres.get("shots") or [])[:3]):
        db.execute("UPDATE shots SET prompt=? WHERE id=?", (mv_prompts[j], sh["id"]))
    print("mv project:", mpid, "script:", msid, "shots:", mvres.get("count"))

    # 资产洞察：给林夏生成原文证据与母版描述，再设为母版
    try:
        api("/api/assets/%s/evidence" % lin, "POST", {})
        api("/api/assets/%s/adopt" % lin, "POST", {})
        ins = api("/api/assets/%s/insight" % lin)
        print("asset insight variants=%d evidence=%d usage_shots=%d" % (len(ins.get("variants") or []), len(ins.get("evidence") or []), len((ins.get("usage") or {}).get("shots") or [])))
    except Exception as e:
        print("asset insight warn:", e)

    print("DONE project1=%s mv=%s" % (pid, mpid))


if __name__ == "__main__":
    main()
