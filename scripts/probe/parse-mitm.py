# 解析 mitmproxy 抓包：聚焦 VPC Qoder 网关与 WebSocket 帧。
# 只打印 URL、状态、字段名与片段；token 打码。
import re
import sys
import json
from mitmproxy.io import FlowReader

PATH = sys.argv[1] if len(sys.argv) > 1 else "captures/qoder-proxy.mitm"

def mask(s):
    s = re.sub(r"sat-[A-Za-z0-9._-]{20,}", "sat-***", s or "")
    s = re.sub(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}", "JWT***", s)
    return s

def try_json(text):
    try:
        return json.loads(text)
    except Exception:
        return None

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

def maybe_decode(text):
    if not text:
        return text
    t = text.lstrip()
    if t.startswith("{") or t.startswith("["):
        return text
    try:
        d = decode_cosy(text)
        return d if d.strip().startswith("{") or d.strip().startswith("[") else text
    except Exception:
        return text

flows = []
with open(PATH, "rb") as f:
    for flow in FlowReader(f).stream():
        flows.append(flow)

print(f"flows={len(flows)}")

hosts = {}
for fl in flows:
    try:
        h = fl.request.host
    except Exception:
        continue
    hosts[h] = hosts.get(h, 0) + 1
print("hosts:", ", ".join(f"{k}({v})" for k, v in sorted(hosts.items(), key=lambda x: -x[1])[:15]))

# 1) VPC Qoder HTTP 请求
from collections import Counter
summary = Counter(
    (fl.request.method, fl.request.pretty_url.split("?")[0])
    for fl in flows
    if "qoder" in fl.request.pretty_url
)
print("\n=== URL SUMMARY ===")
for (m, u), n in summary.most_common(40):
    print(f"{n:3} {m} {u}")

for fl in flows:
    url = fl.request.pretty_url
    if "qoder" not in url.lower():
        continue
    if not re.search(r"model|chat|completion|catalog|agent", url, re.I):
        continue
    resp = fl.response
    code = resp.status_code if resp else "-"
    req_body = maybe_decode(fl.request.get_text(strict=False) or "")
    resp_body = maybe_decode((resp.get_text(strict=False) or "")) if resp else ""
    print(f"\n=== {fl.request.method} {url} -> {code} req={len(req_body)} resp={len(resp_body)}")
    for k, v in fl.request.headers.items():
        if k.lower() in ("authorization", "cosy-key", "cookie"):
            v = v[:16] + "***"
        print(f"  H {k}: {mask(v)[:160]}")
    if req_body:
        print("  REQ:", mask(req_body[:700]))
    if resp_body:
        j = try_json(resp_body)
        if isinstance(j, dict):
            print("  RESP_KEYS:", list(j.keys())[:20])
        print("  RESP:", mask(resp_body[:1200]))

# 2) WebSocket 帧：搜 modelCatalog / 模型 key
for fl in flows:
    ws = getattr(fl, "websocket", None)
    if not ws:
        continue
    msgs = getattr(ws, "messages", []) or []
    hits = []
    for m in msgs:
        try:
            text = m.content.decode("utf-8", "ignore") if isinstance(m.content, bytes) else str(m.content)
        except Exception:
            continue
        if re.search(r"modelCatalog|mmodel_latest|minimax|model_catalog", text, re.I):
            hits.append(text)
    if hits:
        print(f"\n=== WS {fl.request.pretty_url} frames={len(msgs)} hits={len(hits)}")
        for text in hits[:3]:
            print("  ", mask(text[:1500]))

# 3) 全文搜索 modelCatalog
print("\n=== SEARCH modelCatalog ===")
found = 0
for fl in flows:
    for label, blob in (("REQ", fl.request.get_text(strict=False) or ""), ("RESP", (fl.response.get_text(strict=False) or "") if fl.response else "")):
        if "modelCatalog" in blob or "model_catalog" in blob:
            i = blob.find("modelCatalog") if "modelCatalog" in blob else blob.find("model_catalog")
            print(f"  {fl.request.pretty_url} {label}: ...{mask(blob[max(0,i-300):i+900])}...")
            found += 1
            if found >= 5:
                break
    if found >= 5:
        break
print(f"modelCatalog hits={found}")
