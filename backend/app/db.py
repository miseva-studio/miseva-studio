import sqlite3, json, os, threading, time, uuid
from contextlib import contextmanager

try:
    from cryptography.fernet import Fernet
except Exception:
    Fernet = None

DATA_DIR = os.environ.get("AISTUDIO_DATA", "/opt/aistudio/data")
DB_PATH = os.path.join(DATA_DIR, "app.db")
KEY_FILE = os.path.join(DATA_DIR, ".enc_key")
os.makedirs(DATA_DIR, exist_ok=True)

_conn = None
_lock = threading.RLock()
_fernet = None


def conn():
    global _conn
    if _conn is None:
        _conn = sqlite3.connect(DB_PATH, check_same_thread=False)
        _conn.row_factory = sqlite3.Row
        _conn.execute("PRAGMA journal_mode=WAL")
        _conn.execute("PRAGMA busy_timeout=5000")
    return _conn


# ---------------- secret encryption (keys at rest) ----------------
def _get_fernet():
    global _fernet
    if _fernet is None:
        if Fernet is None:
            return None
        try:
            if not os.path.exists(KEY_FILE):
                with open(KEY_FILE, "wb") as f:
                    f.write(Fernet.generate_key())
                try:
                    os.chmod(KEY_FILE, 0o600)
                except Exception:
                    pass
            _fernet = Fernet(open(KEY_FILE, "rb").read().strip())
        except Exception:
            return None
    return _fernet


def enc_secret(s):
    s = s or ""
    if not s or s.startswith("enc:v1:"):
        return s
    f = _get_fernet()
    if not f:
        return s
    try:
        return "enc:v1:" + f.encrypt(s.encode("utf-8")).decode("ascii")
    except Exception:
        return s


def dec_secret(s):
    s = s or ""
    if not s.startswith("enc:v1:"):
        return s
    f = _get_fernet()
    if not f:
        return ""
    try:
        return f.decrypt(s[7:].encode("ascii")).decode("utf-8")
    except Exception:
        return ""


def _mask_secret(s):
    s = s or ""
    if not s:
        return ""
    if len(s) <= 4:
        return "sk-***"
    return "sk-***" + s[-4:]


def mask_key(s):
    return _mask_secret(s)


SCHEMA = """
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS providers(
  id TEXT PRIMARY KEY, name TEXT, kind TEXT DEFAULT 'llm', base_url TEXT,
  api_key TEXT, models TEXT DEFAULT '[]', enabled INTEGER DEFAULT 1, created_at INTEGER,
  thinking TEXT DEFAULT '', test_ok TEXT DEFAULT '', test_at INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY, name TEXT, description TEXT DEFAULT '',
  created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS conversations(
  id TEXT PRIMARY KEY, project_id TEXT, title TEXT, created_at INTEGER, last_at INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS messages(
  id TEXT PRIMARY KEY, conversation_id TEXT, role TEXT, content TEXT,
  meta TEXT DEFAULT '{}', created_at INTEGER);
CREATE TABLE IF NOT EXISTS assets(
  id TEXT PRIMARY KEY, project_id TEXT, kind TEXT, name TEXT, path TEXT,
  prompt TEXT DEFAULT '', meta TEXT DEFAULT '{}', created_at INTEGER);
CREATE TABLE IF NOT EXISTS scripts(
  id TEXT PRIMARY KEY, project_id TEXT, title TEXT, content TEXT,
  created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS script_segments(
  id TEXT PRIMARY KEY, project_id TEXT, script_id TEXT, idx INTEGER,
  title TEXT DEFAULT '', duration INTEGER DEFAULT 0, content TEXT DEFAULT '',
  status TEXT DEFAULT '待制作', created_at INTEGER);
CREATE TABLE IF NOT EXISTS shots(
  id TEXT PRIMARY KEY, project_id TEXT, script_id TEXT, segment_id TEXT DEFAULT '',
  idx INTEGER, title TEXT DEFAULT '', scene TEXT DEFAULT '', shot_size TEXT DEFAULT '',
  duration TEXT DEFAULT '', description TEXT DEFAULT '', dialogue TEXT DEFAULT '',
  camera TEXT DEFAULT '', prompt TEXT DEFAULT '', status TEXT DEFAULT 'idle',
  asset_id TEXT DEFAULT '', created_at INTEGER);
CREATE TABLE IF NOT EXISTS script_history(
  id TEXT PRIMARY KEY, script_id TEXT, project_id TEXT, title TEXT, content TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS tasks(
  id TEXT PRIMARY KEY, project_id TEXT, type TEXT, status TEXT DEFAULT 'pending',
  progress INTEGER DEFAULT 0, payload TEXT DEFAULT '{}', result TEXT DEFAULT '{}',
  error TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS canvases(
  id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', title TEXT DEFAULT '',
  source_type TEXT DEFAULT '', source_id TEXT DEFAULT '',
  data TEXT DEFAULT '{}', created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS canvas_snapshots(
  id TEXT PRIMARY KEY, canvas_id TEXT, title TEXT DEFAULT '', data TEXT DEFAULT '{}', created_at INTEGER);
"""

DEFAULT_SETTINGS = {
    "app": {"name": "觅映", "version": "0.1.0", "update_manifest": ""},
    "active_llm": {"provider_id": "", "model": ""},
    "active_image": {"provider_id": "", "model": ""},
    "active_video": {"provider_id": "", "model": ""},
    "purposes": {"storyboard": {"provider_id": "", "model": ""}},
    "backup_llm": {"provider_id": "", "model": "", "enabled": False},
    "comfyui": {"url": os.environ.get("COMFY_URL", "http://127.0.0.1:%s" % os.environ.get("COMFY_PORT", "6008")), "enabled": False, "mode": "qwen_image",
               "unet": "qwen_image_2512_fp8_e4m3fn.safetensors",
               "clip": "qwen_2.5_vl_7b_fp8_scaled.safetensors",
               "vae": "qwen_image_vae.safetensors",
               "lora": "", "lora_strength": 1.0,
               "steps": 30, "cfg": 3.0, "sampler": "euler", "scheduler": "simple", "checkpoint": ""},
    "network": {"academic": True, "hf_endpoint": "https://hf-mirror.com", "github_proxy": "https://gh-proxy.com/"},
    "access": {"enabled": False, "pw_salt": "", "pw_hash": "", "token_secret": ""},
    "video": {"iface": "local", "backup": "", "fail_switch": True, "wf": "", "interp": "off", "interp_x": 2},
}


def _ensure_col(c, table, col, ddl):
    cols = [r[1] for r in c.execute(f"PRAGMA table_info({table})").fetchall()]
    if col not in cols:
        c.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")


KB_SCHEMA = """
CREATE TABLE IF NOT EXISTS kb_bases(
  id TEXT PRIMARY KEY, name TEXT, description TEXT DEFAULT '', creator TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1, project_id TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS kb_folders(
  id TEXT PRIMARY KEY, kb_id TEXT, parent_id TEXT DEFAULT '', name TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS kb_docs(
  id TEXT PRIMARY KEY, kb_id TEXT, folder_id TEXT DEFAULT '', name TEXT, ext TEXT DEFAULT '',
  size INTEGER DEFAULT 0, chunks INTEGER DEFAULT 0, status TEXT DEFAULT '就绪',
  content TEXT DEFAULT '', project_id TEXT DEFAULT '', script_id TEXT DEFAULT '',
  kind TEXT DEFAULT '', source TEXT DEFAULT '',
  created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS kb_doc_versions(
  id TEXT PRIMARY KEY, doc_id TEXT, kb_id TEXT DEFAULT '', name TEXT DEFAULT '',
  content TEXT DEFAULT '', source TEXT DEFAULT '', created_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_kb_items ON kb_docs(kb_id, folder_id);
CREATE INDEX IF NOT EXISTS idx_kb_versions ON kb_doc_versions(doc_id, created_at);
"""

SKILL_SCHEMA = """
CREATE TABLE IF NOT EXISTS experts(
  id TEXT PRIMARY KEY, name TEXT, avatar TEXT DEFAULT '', descr TEXT DEFAULT '',
  copy_policy TEXT DEFAULT 'copy', allow_download INTEGER DEFAULT 1,
  created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS skills(
  id TEXT PRIMARY KEY, expert_id TEXT, slug TEXT, descr TEXT DEFAULT '',
  name_cn TEXT DEFAULT '', name_en TEXT DEFAULT '',
  brief_cn TEXT DEFAULT '', brief_en TEXT DEFAULT '',
  emoji TEXT DEFAULT '', source TEXT DEFAULT '技能包',
  skill_md TEXT DEFAULT '', readme TEXT DEFAULT '', meta_extra TEXT DEFAULT '', files_extra TEXT DEFAULT '',
  created_at INTEGER, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_skills_expert ON skills(expert_id);
"""


def init():
    with _lock:
        c = conn()
        c.executescript(SCHEMA)
        c.executescript(KB_SCHEMA)
        c.executescript(SKILL_SCHEMA)
        # schema migrations（集中在这里，不再散落在路由里）
        _ensure_col(c, "providers", "thinking", "TEXT DEFAULT ''")
        _ensure_col(c, "projects", "cover", "TEXT DEFAULT ''")
        _ensure_col(c, "projects", "pinned", "INTEGER DEFAULT 0")
        _ensure_col(c, "conversations", "pinned", "INTEGER DEFAULT 0")
        _ensure_col(c, "conversations", "kb_id", "TEXT DEFAULT ''")
        _ensure_col(c, "conversations", "last_at", "INTEGER DEFAULT 0")
        _ensure_col(c, "conversations", "origin", "TEXT DEFAULT ''")
        _ensure_col(c, "conversations", "script_id", "TEXT DEFAULT ''")
        _ensure_col(c, "shots", "params", "TEXT DEFAULT '{}'")
        _ensure_col(c, "shots", "slots", "TEXT DEFAULT '{}'")
        _ensure_col(c, "shots", "prompt_cn", "TEXT DEFAULT ''")
        _ensure_col(c, "shots", "prompt_locked", "INTEGER DEFAULT 0")
        _ensure_col(c, "shots", "prompt_stale", "TEXT DEFAULT ''")
        _ensure_col(c, "shots", "video_stale", "TEXT DEFAULT ''")
        try:
            c.execute("CREATE TABLE IF NOT EXISTS shot_takes (id TEXT PRIMARY KEY, shot_id TEXT, project_id TEXT, number INTEGER, asset_id TEXT DEFAULT '', file TEXT DEFAULT '', url TEXT DEFAULT '', source TEXT DEFAULT '', duration REAL DEFAULT 0, status TEXT DEFAULT 'pending', chosen INTEGER DEFAULT 0, starred INTEGER DEFAULT 0, shelved INTEGER DEFAULT 0, params TEXT DEFAULT '{}', prompt TEXT DEFAULT '', seed INTEGER DEFAULT 0, task_id TEXT DEFAULT '', error TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER)")
            c.execute("CREATE INDEX IF NOT EXISTS idx_takes_shot ON shot_takes(shot_id, number)")
            c.execute("CREATE INDEX IF NOT EXISTS idx_takes_project ON shot_takes(project_id)")
        except Exception:
            pass
        # 旧会话 last_at 回填（最后一条消息时间，ms；无消息用创建时间）
        try:
            c.execute("UPDATE conversations SET last_at = COALESCE((SELECT MAX(created_at) FROM messages WHERE conversation_id=conversations.id), created_at*1000) WHERE COALESCE(last_at,0)=0")
        except Exception:
            pass
        # 旧会话 kb_id 一次性回填（只执行一次，避免把以后“不使用项目库”的新会话误归到项目库）
        try:
            _done = c.execute("SELECT value FROM settings WHERE key='mig_conv_kb_v1'").fetchone()
            if not _done:
                try:
                    c.execute("CREATE TABLE IF NOT EXISTS kb_bases(id TEXT PRIMARY KEY, name TEXT, description TEXT DEFAULT '', creator TEXT DEFAULT '', enabled INTEGER DEFAULT 1, project_id TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER)")
                except Exception:
                    pass
                _rows = c.execute("SELECT id, project_id FROM conversations WHERE COALESCE(kb_id,'')=''").fetchall()
                for (_cid, _pid) in _rows:
                    _kid = ''
                    if _pid:
                        _r = c.execute("SELECT id FROM kb_bases WHERE project_id=? ORDER BY created_at, rowid LIMIT 1", (_pid,)).fetchone()
                        if _r:
                            _kid = (_r[0] or '').strip()
                    if not _kid:
                        _ms = c.execute("SELECT meta FROM messages WHERE conversation_id=? AND role='user' ORDER BY created_at DESC, rowid DESC", (_cid,)).fetchall()
                        for (_meta,) in _ms:
                            try:
                                _m = json.loads(_meta or '{}')
                            except Exception:
                                _m = {}
                            _k = ((_m.get('kb_id') if isinstance(_m, dict) else '') or '').strip()
                            if _k:
                                _kid = _k
                                break
                    if _kid:
                        c.execute("UPDATE conversations SET kb_id=? WHERE id=?", (_kid, _cid))
                c.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('mig_conv_kb_v1','1')")
        except Exception:
            pass
        _ensure_col(c, "skills", "meta_extra", "TEXT DEFAULT ''")
        _ensure_col(c, "skills", "files_extra", "TEXT DEFAULT ''")
        _ensure_col(c, "kb_bases", "project_id", "TEXT DEFAULT ''")
        _ensure_col(c, "kb_docs", "project_id", "TEXT DEFAULT ''")
        _ensure_col(c, "kb_docs", "script_id", "TEXT DEFAULT ''")
        _ensure_col(c, "kb_docs", "kind", "TEXT DEFAULT ''")
        _ensure_col(c, "kb_docs", "source", "TEXT DEFAULT ''")
        _ensure_col(c, "providers", "test_ok", "TEXT DEFAULT ''")
        _ensure_col(c, "providers", "test_at", "INTEGER DEFAULT 0")
        _ensure_col(c, "shots", "segment_id", "TEXT DEFAULT ''")
        _ensure_col(c, "script_segments", "duration", "INTEGER DEFAULT 0")
        _ensure_col(c, "script_segments", "status", "TEXT DEFAULT '待制作'")
        try:
            c.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_shots_segment ON shots(segment_id) WHERE segment_id != '' AND segment_id IS NOT NULL")
            c.execute("CREATE INDEX IF NOT EXISTS idx_segments_project ON script_segments(project_id, script_id, idx)")
            c.execute("CREATE INDEX IF NOT EXISTS idx_shots_project ON shots(project_id, script_id, idx)")
            c.execute("CREATE INDEX IF NOT EXISTS idx_canvases_project ON canvases(project_id)")
            c.execute("CREATE INDEX IF NOT EXISTS idx_canvas_snapshots_canvas ON canvas_snapshots(canvas_id, created_at)")
            c.execute("CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at)")
            c.execute("DROP INDEX IF EXISTS idx_conversations_kb_sort")
            c.execute("CREATE INDEX IF NOT EXISTS idx_conversations_kb_sort ON conversations(COALESCE(kb_id,''), pinned, last_at)")
            c.execute("CREATE INDEX IF NOT EXISTS idx_conversations_last ON conversations(pinned, last_at)")
        except Exception:
            pass
        c.commit()
    # 加密历史明文 api_key
    try:
        for r in query("SELECT id, api_key FROM providers"):
            k = r.get("api_key") or ""
            if k and not k.startswith("enc:v1:"):
                execute("UPDATE providers SET api_key=? WHERE id=?", (enc_secret(k), r["id"]))
    except Exception:
        pass
    for k, v in DEFAULT_SETTINGS.items():
        cur = get_setting(k)
        if cur is None:
            set_setting(k, v)
        elif isinstance(v, dict) and isinstance(cur, dict):
            merged = {**v, **cur}
            if merged != cur:
                set_setting(k, merged)


def now():
    return int(time.time())


def uid(n=12):
    return uuid.uuid4().hex[:n]


def query(sql, args=()):
    with _lock:
        cur = conn().execute(sql, args)
        return [dict(r) for r in cur.fetchall()]


def one(sql, args=()):
    rows = query(sql, args)
    return rows[0] if rows else None


def execute(sql, args=()):
    with _lock:
        cur = conn().execute(sql, args)
        conn().commit()
        return cur.lastrowid


@contextmanager
def tx():
    """事务：多条写操作一次提交，异常回滚。"""
    with _lock:
        c = conn()
        try:
            yield c
            c.commit()
        except Exception:
            try:
                c.rollback()
            except Exception:
                pass
            raise


def get_setting(key, default=None):
    row = one("SELECT value FROM settings WHERE key=?", (key,))
    if not row:
        return default
    try:
        return json.loads(row["value"])
    except Exception:
        return default


def set_setting(key, value):
    execute(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, json.dumps(value, ensure_ascii=False)),
    )


def jload(s, default=None):
    try:
        return json.loads(s) if s else (default if default is not None else {})
    except Exception:
        return default if default is not None else {}
