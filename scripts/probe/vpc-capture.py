# 从 mitm 抓包提取 VPC Qoder 的模型列表与聊天请求形状。
# 只打印模型 key/名称/上下文与请求字段，不打印 token。
import json
import sys
from mitmproxy.io import FlowReader

ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!"

def swap_thirds(s):
    t = len(s) // 3
    return s[-t:] + s[t:-t] + s[:t] if t else s

def decode_cosy(text):
    s = swap_thirds(text.strip())
    out = bytearray()
    for g in range(0, len(s) - 3, 4):
        vals = [ALPHABET.index(c) for c in s[g:g + 4] if c != "$"]
        x = 0
        for v in vals:
            x = x * 64 + v
        n = (6 * len(vals)) // 8
        for k in range(n):
            out.append((x >> (6 * len(vals) - 8 * (k + 1))) & 255)
    return out.decode("utf-8", "ignore")

path = sys.argv[1] if len(sys.argv) > 1 else "captures/qoder-proxy.mitm"
with open(path, "rb") as f:
    flows = list(FlowReader(f).stream())

seen_model = False
seen_chat = False
for fl in flows:
    url = fl.request.pretty_url

    if not seen_model and "/model/list" in url:
        text = fl.response.get_text(strict=False) if fl.response else ""
        try:
            j = json.loads(text)
        except Exception:
            print("model/list not JSON, len", len(text))
            continue
        seen_model = True
        print("model/list keys:", list(j.keys()))
        for scene in ["chat", "service_account", "app"]:
            arr = j.get(scene) or []
            if not isinstance(arr, list):
                continue
            print(f"\nSCENE {scene}: {len(arr)}")
            for m in arr:
                ctx = m.get("context_config") or {}
                ctxs = "/".join(f"{k}={v.get('token_count', v)}" for k, v in ctx.items())
                print(
                    f"  {str(m.get('key')):22} {str(m.get('display_name', '')):20} "
                    f"enable={m.get('enable')} ctx={ctxs or m.get('max_input_tokens')}"
                )

    if not seen_chat and "agent_chat_generation" in url:
        raw = fl.request.get_text(strict=False) or ""
        text = raw
        try:
            text = decode_cosy(raw)
        except Exception:
            pass
        try:
            j = json.loads(text)
        except Exception:
            print("chat req not JSON, len", len(raw))
            continue
        seen_chat = True
        print("\nCHAT request keys:", list(j.keys()))
        for k in [
            "model_config", "business", "parameters", "agent_id", "task_id",
            "session_type", "source", "version", "aliyun_user_type",
        ]:
            if k in j:
                print(f"  {k}=", json.dumps(j[k], ensure_ascii=False)[:300])
        print("  custom_context?", "custom_context" in j)
        msgs = j.get("messages") or []
        print("  messages:", len(msgs))
        for m in msgs[-2:]:
            print("   msg:", json.dumps(m, ensure_ascii=False)[:220])
        break
