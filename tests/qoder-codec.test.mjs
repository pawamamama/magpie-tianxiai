import { test } from "node:test"
import assert from "node:assert/strict"
import {
  ALPHABET,
  decodeBody,
  encodeBody,
  segmentEncode,
  swapThirds,
} from "../lib/qoder-codec.mjs"

test("ALPHABET 是 64 个互不相同的字符", () => {
  assert.equal(ALPHABET.length, 64)
  assert.equal(new Set(ALPHABET).size, 64)
})

test("encodeBody/decodeBody 往返 ASCII、中文与 JSON", () => {
  const samples = [
    "",
    "hello",
    "你好，天禧AI。",
    JSON.stringify({ request_id: "abc", messages: [{ role: "user", content: "你好" }] }),
    "emoji 🙂 and quotes \"x\" and ampersand & percent %",
  ]
  for (const sample of samples) {
    const wire = encodeBody(sample)
    assert.equal(decodeBody(wire), sample, `往返失败: ${sample.slice(0, 30)}`)
  }
})

test("segmentEncode 只使用 ALPHABET，并用 $ 补到 4 的倍数", () => {
  const wire = segmentEncode(Buffer.from("abcdef", "utf8"))
  assert.equal(wire.length % 4, 0)
  for (const char of wire) {
    assert.ok(char === "$" || ALPHABET.includes(char), `非法字符: ${char}`)
  }
})

test("swapThirds 是首尾三段的交换，长度不足 3 时原样返回", () => {
  assert.equal(swapThirds(""), "")
  assert.equal(swapThirds("ab"), "ab")
  assert.equal(swapThirds("abcdef").length, 6)
  // 三等分：ab|cdef|gh -> gh|cdef|ab
  assert.equal(swapThirds("abcdefgh"), "ghcdefab")
})

test("decodeBody 跳过非法字符所在的 4 字符组，不抛异常", () => {
  const wire = encodeBody("ok")
  const broken = `${wire}!!!!`
  assert.doesNotThrow(() => decodeBody(broken))
})
