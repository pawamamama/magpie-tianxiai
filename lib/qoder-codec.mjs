// COSY 编解码：Qoder 客户端对请求体做的轻量混淆，不是加密。
//
// 算法来源（MIT 许可）：
//   @magpie-community/opencode-qoder-auth/index.mjs —— ALPHABET / segmentEncode /
//   swapThirds / encodeBody / decodeBody，与本文件逐行同构。
//   MIT License, Copyright (c) 2025 magpie-community contributors.
//
// 规则：
//   1. segmentEncode：把 UTF-8 字节按 6 bit 一组映射到 ALPHABET，末尾补 '$'
//      到 4 的倍数（与 base64 的 padding 位置相同，但字母表和填充符不同）。
//   2. swapThirds：把字符串三等分，首尾两段交换。
//   3. encodeBody = swapThirds(segmentEncode(bytes))；decodeBody 是它的逆。
//
// 注意：这不是安全边界，只是协议格式。不要用它保护任何秘密。

export const ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!"

/**
 * 把字节序列编码成 COSY 字符段（未做 swapThirds）。
 * @param {Uint8Array|Buffer|number[]} bytes
 * @returns {string}
 */
export function segmentEncode(bytes) {
  let s = ""
  let acc = 0
  let nb = 0
  for (const b of bytes) {
    acc = ((acc << 8) | (b & 0xff)) & 0xffffff
    nb += 8
    while (nb >= 6) {
      nb -= 6
      s += ALPHABET[(acc >> nb) & 63]
    }
  }
  if (nb > 0) s += ALPHABET[(acc << (6 - nb)) & 63]
  while (s.length % 4) s += "$"
  return s
}

/**
 * 把字符串三等分并交换首尾；长度不足 3 时原样返回。
 * @param {string} s
 * @returns {string}
 */
export function swapThirds(s) {
  const text = String(s ?? "")
  const t = Math.floor(text.length / 3)
  return t ? text.slice(text.length - t) + text.slice(t, text.length - t) + text.slice(0, t) : text
}

/**
 * 明文字符串 -> COSY 线上格式。
 * @param {string} text
 * @returns {string}
 */
export function encodeBody(text) {
  return swapThirds(segmentEncode(Buffer.from(String(text ?? ""), "utf8")))
}

/**
 * COSY 线上格式 -> 明文字符串。非法字符所在的 4 字符组会被跳过，
 * 避免坏数据把整段解码成乱码；调用方仍应校验结果是否是合法 JSON。
 * @param {string} wire
 * @returns {string}
 */
export function decodeBody(wire) {
  const s = swapThirds(String(wire ?? "").trim())
  const out = []
  for (let g = 0; g + 4 <= s.length; g += 4) {
    const vals = []
    let bad = false
    for (const c of s.slice(g, g + 4)) {
      if (c === "$") continue
      const v = ALPHABET.indexOf(c)
      if (v < 0) {
        bad = true
        break
      }
      vals.push(v)
    }
    if (bad || vals.length === 0) continue
    let x = 0
    for (const v of vals) x = x * 64 + v
    const n = Math.floor((6 * vals.length) / 8)
    for (let k = 0; k < n; k++) {
      out.push(Math.floor(x / 2 ** (6 * vals.length - 8 * (k + 1))) & 255)
    }
  }
  return Buffer.from(out).toString("utf8")
}
