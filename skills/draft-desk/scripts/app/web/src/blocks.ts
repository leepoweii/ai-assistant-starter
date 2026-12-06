import type { JSONContent } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'

// 一個「單位」＝原檔裡一個最上層區塊的原文。sepBefore 是它和前一塊之間的原文（空行等）。
export interface Unit { raw: string; sepBefore: string }
export interface Model {
  units: Unit[]
  tail: string // 最後一塊之後的原文（通常是結尾換行）
  base: string[] // 每個單位載入時的序列化結果，用來判斷「這塊有沒有被改過」
  nodes: JSONContent[] // 每個單位對應的編輯器節點（一對一）
}

const stripEdges = (s: string) => s.replace(/^\n+/, '').replace(/\n+$/, '')

export function serializeNode(mm: MarkdownManager, node: JSONContent): string {
  if (node.type === 'rawBlock') return node.attrs?.raw ?? ''
  return compactTables(stripEdges(mm.serialize({ type: 'doc', content: [node] })))
}

// 官方序列化會把表格補空白對齊欄寬；改一格就整張表重排，diff 會很吵。輸出一律用緊湊格式。
function compactTableLine(line: string): string {
  if (!/^\s*\|/.test(line)) return line
  const cells = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/)
  return '| ' + cells.map(c => (/^\s*:?-+:?\s*$/.test(c) ? c.trim().replace(/-+/, '---') : c.trim())).join(' | ') + ' |'
}
function compactTables(s: string) {
  return s.split('\n').map(compactTableLine).join('\n')
}

// 原文解析成剛好一個節點，而且序列化結果的每一行都對得回原文（只差跳脫字元、表格空白、鬆散清單的空行），
// 才交給所見即所得；否則整段當原始碼區塊保留，避免編輯器默默丟掉它看不懂的語法
export function unitNode(mm: MarkdownManager, raw: string): JSONContent {
  const content = mm.parse(raw).content ?? []
  if (content.length === 1) {
    if (content[0].type === 'comment') return content[0]
    if (lineMap(raw, serializeNode(mm, content[0]))) return content[0]
  }
  return { type: 'rawBlock', attrs: { raw } }
}

const lineKey = (l: string) => compactTableLine(l).replace(/\\([!-\/:-@\[-`{-~])/g, '$1').trimEnd()

// 序列化結果第 i 行對應原文第幾行；有任何一行對不上、或原文有非空白行沒被對到，回傳 null
function lineMap(raw: string, base: string): number[] | null {
  const R = raw.split('\n'), B = base.split('\n')
  const pairs = lcs(B, R, (x, y) => lineKey(x) === lineKey(y))
  if (pairs.length !== B.length) return null
  const used = new Set(pairs.map(p => p[1]))
  if (R.some((l, i) => !used.has(i) && l.trim() !== '')) return null
  return pairs.map(p => p[1])
}

export function buildModel(mm: MarkdownManager, text: string): Model {
  const toks = mm.instance.lexer(text)
  const units: Unit[] = []
  let pending = ''
  for (const t of toks) {
    if (t.type === 'space') { pending += t.raw; continue }
    const raw = t.raw.replace(/\n+$/, '')
    units.push({ raw, sepBefore: pending })
    pending = t.raw.slice(raw.length)
  }
  const nodes = units.map(u => unitNode(mm, u.raw))
  return { units, tail: pending, nodes, base: nodes.map(n => serializeNode(mm, n)) }
}

// 最長共同子序列，回傳配對 [i, j]
function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): [number, number][] {
  const n = a.length, m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = eq(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: [number, number][] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (eq(a[i], b[j])) { out.push([i, j]); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  return out
}

// 改過的區塊：把「載入時序列化 → 現在序列化」的逐行差異套到原文上，
// 所以清單裡只改一項、表格只改一格時，其他行保持原檔位元組
function merge3(raw: string, base: string, cur: string): string {
  const map = lineMap(raw, base)
  if (!map) return cur
  const R = raw.split('\n'), B = base.split('\n'), C = cur.split('\n')
  const keptB = new Map<number, number>() // base 行 → cur 行
  for (const [bi, ci] of lcs(B, C, (x, y) => lineKey(x) === lineKey(y))) keptB.set(bi, ci)
  const rawToBase = new Map(map.map((ri, bi) => [ri, bi]))
  const out: string[] = []
  let nextC = 0
  const emitInserted = (upto: number) => { while (nextC < upto) out.push(C[nextC++]) }
  for (let ri = 0; ri < R.length; ri++) {
    const bi = rawToBase.get(ri)
    if (bi === undefined) { out.push(R[ri]); continue } // 原文獨有的空行
    const ci = keptB.get(bi)
    if (ci === undefined) {
      // 這行被刪或被改：改後的新行就放在原位置，不要等到下一個沒改的行才補（中間可能隔著原文空行）
      let upto = C.length
      for (let b = bi + 1; b < B.length; b++) if (keptB.has(b)) { upto = keptB.get(b)!; break }
      emitInserted(upto)
      continue
    }
    emitInserted(ci)
    out.push(R[ri]); nextC = ci + 1
  }
  emitInserted(C.length)
  return out.join('\n')
}

type Item = { cur?: number; base?: number }

export function serializeDoc(mm: MarkdownManager, model: Model, curNodes: JSONContent[]): string {
  const curSer = curNodes.map(n => serializeNode(mm, n))
  const matches = lcs(curSer, model.base, (x, y) => x === y)
  const items: Item[] = []
  let ci = 0, bj = 0
  const flushGap = (cEnd: number, bEnd: number) => {
    // 兩個錨點之間：數量對得上的位置視為「同一塊被改了」，多的是新增或刪除
    while (ci < cEnd && bj < bEnd) items.push({ cur: ci++, base: bj++ })
    while (bj < bEnd) bj++
    while (ci < cEnd) items.push({ cur: ci++ })
  }
  for (const [c, b] of matches) { flushGap(c, b); items.push({ cur: ci++, base: bj++ }) }
  flushGap(curSer.length, model.base.length)

  let out = ''
  items.forEach((it, k) => {
    const node = curNodes[it.cur!]
    let text: string, sep: string
    if (it.base !== undefined) {
      const u = model.units[it.base]
      text = curSer[it.cur!] === model.base[it.base] ? u.raw : merge3(u.raw, model.base[it.base], curSer[it.cur!])
      sep = k === 0 ? (model.units[0]?.sepBefore ?? '') : u.sepBefore
      if (k > 0 && it.base === 0) sep = node.type === 'comment' ? '\n' : '\n\n'
    } else {
      text = curSer[it.cur!]
      sep = k === 0 ? '' : node.type === 'comment' ? '\n' : '\n\n'
    }
    out += sep + text
  })
  if (!items.length) return ''
  // 原檔結尾有沒有換行照舊；原本是空檔才補一個
  return out + (model.units.length ? model.tail : '\n')
}
