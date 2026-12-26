"""发布清单签名校验（可选，Ed25519）。

- 更新清单带 signature 时：必须用本机内置公钥（deploy/release_pubkey.pem 或环境变量 MISEVA_RELEASE_PUBKEY）验签通过；
- 没有 signature 时：沿用 sha256 完整性校验（不强制签名，向后兼容旧发布流程）。
"""
import base64
import json
import os

from . import config as cfg


def _pubkey():
    pem = os.environ.get("MISEVA_RELEASE_PUBKEY", "")
    if pem:
        return pem.encode("utf-8") if isinstance(pem, str) else pem
    for p in (os.path.join(cfg.APP_DIR, "deploy", "release_pubkey.pem"),
              os.path.join(cfg.APP_DIR, "deploy", "release_signing_pub.pem")):
        if os.path.isfile(p):
            try:
                return open(p, "rb").read()
            except Exception:
                pass
    return b""


def canonical(manifest):
    m = {k: v for k, v in (manifest or {}).items() if k not in ("signature", "signature_alg")}
    return json.dumps(m, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def verify_manifest_signature(manifest):
    sig = (manifest or {}).get("signature")
    if not sig:
        return {"signed": False}
    try:
        from cryptography.hazmat.primitives.serialization import load_pem_public_key
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        from cryptography.exceptions import InvalidSignature
    except Exception:
        raise RuntimeError("缺少 cryptography，无法校验签名")
    pem = _pubkey()
    if not pem:
        raise RuntimeError("更新清单带签名，但本机未配置发布公钥（deploy/release_pubkey.pem）")
    try:
        pub = load_pem_public_key(pem)
    except Exception as e:
        raise RuntimeError("发布公钥解析失败：" + str(e)[:80])
    if not isinstance(pub, Ed25519PublicKey):
        raise RuntimeError("发布公钥不是 Ed25519")
    try:
        raw = base64.b64decode(sig)
        pub.verify(raw, canonical(manifest))
    except InvalidSignature:
        raise RuntimeError("签名与清单内容不匹配")
    except Exception as e:
        raise RuntimeError("验签失败：" + str(e)[:80])
    return {"signed": True}


def sign_manifest(manifest, private_key_path):
    """发布端使用：用 Ed25519 私钥对清单签名，返回带 signature 字段的新清单。"""
    from cryptography.hazmat.primitives.serialization import load_pem_private_key
    key = load_pem_private_key(open(private_key_path, "rb").read(), password=None)
    sig = key.sign(canonical(manifest))
    out = dict(manifest)
    out["signature"] = base64.b64encode(sig).decode("ascii")
    out["signature_alg"] = "ed25519"
    return out
