// 不經瀏覽器，直接驗「只回寫改過的區塊」的核心邏輯
import { MarkdownManager } from '@tiptap/markdown'
import { extensions } from '../src/extensions.ts'
import { buildModel, serializeDoc } from '../src/blocks.ts'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const mm = new MarkdownManager({ extensions })
const file = process.argv[2] || new URL('../../testdata/fixture.md', import.meta.url).pathname
const text = readFileSync(file, 'utf8')
const clone = (x: any) => JSON.parse(JSON.stringify(x))
const changedLines = (a: string, b: string) => {
  const A = a.split('\n'), B = b.split('\n')
  return { a: A.length, b: B.length, diff: A.filter((l, i) => l !== B[i]).length }
}
function findText(n: any, s: string): any {
  if (n.type === 'text' && n.text.includes(s)) return n
  for (const c of n.content || []) { const r = findText(c, s); if (r) return r }
}
let pass = 0
const t = (name: string, fn: () => void) => { fn(); pass++; console.log('ok -', name) }

const m = buildModel(mm, text)
console.log('units', m.units.length, 'rawBlocks', m.nodes.filter(n => n.type === 'rawBlock').length,
  'comments', m.nodes.filter(n => n.type === 'comment').length)

t('零差異：不改直接存，位元組相同', () => assert.equal(serializeDoc(mm, m, clone(m.nodes)), text))

for (const [label, needle, from, to] of [
  ['段落', '晶偉對 AI 的接受度很高', '很高', '極高'],
  ['有序清單裡的一項', '倉庫在系統上收到工作', '一批一批', '分批'],
  ['表格一格', '約一次現場重現', '約一次', '安排一次'],
  ['巢狀清單第二層', '業務不能看到成本', '成本', '進貨成本'],
] as const) {
  t(`改${label}一個詞，只動一行`, () => {
    const nodes = clone(m.nodes)
    const tn = nodes.map((n: any) => findText(n, needle)).find(Boolean)
    assert.ok(tn, '找不到 ' + needle)
    tn.text = tn.text.replace(from, to)
    const out = serializeDoc(mm, m, nodes)
    const c = changedLines(text, out)
    assert.equal(c.a, c.b); assert.equal(c.diff, 1, `${label} 改了 ${c.diff} 行`)
    assert.ok(out.includes(to))
  })
}

t('刪一則註解：只少那一行', () => {
  const nodes = clone(m.nodes)
  const k = nodes.findIndex((n: any) => n.type === 'comment' && n.attrs.text === '第一則')
  nodes.splice(k, 1)
  const out = serializeDoc(mm, m, nodes)
  assert.equal(out, text.replace('<!-- @comment: 第一則 -->\n', ''))
})

t('新增一則註解：段落正下方多一行', () => {
  const nodes = clone(m.nodes)
  const k = nodes.findIndex((n: any) => findText(n, '印出來的條碼都要人工掃描測試'))
  nodes.splice(k + 1, 0, { type: 'comment', attrs: { text: '新註解' } })
  const out = serializeDoc(mm, m, nodes)
  const lines = text.split('\n'), li = lines.findIndex(l => l.startsWith('印出來的條碼都要人工掃描測試'))
  lines.splice(li + 1, 0, '<!-- @comment: 新註解 -->')
  assert.equal(out, lines.join('\n'))
})

t('新增段落：插在中間，其他區塊不變', () => {
  const nodes = clone(m.nodes)
  nodes.splice(4, 0, { type: 'paragraph', content: [{ type: 'text', text: '新的一段' }] })
  const out = serializeDoc(mm, m, nodes)
  assert.ok(out.includes('\n\n新的一段\n\n'))
  assert.equal(out.replace('新的一段\n\n', ''), text)
})

t('刪除一段：只少那段', () => {
  const nodes = clone(m.nodes)
  const k = nodes.findIndex((n: any) => findText(n, '要先「重現」一次錯誤'))
  nodes.splice(k, 1)
  const out = serializeDoc(mm, m, nodes)
  const para = m.units[k].raw
  assert.equal(out, text.replace(para + '\n\n', ''))
})

t('存完重建模型再存：仍零差異（連續存檔穩定）', () => {
  const nodes = clone(m.nodes)
  findText(nodes[2], '').text += '（補）'
  const out1 = serializeDoc(mm, m, nodes)
  const m2 = buildModel(mm, out1)
  assert.equal(serializeDoc(mm, m2, nodes), out1)
})

t('鬆散清單（項目間有空行）改一項：只動那一行、空行保留', () => {
  const src = '# t\n\n1. 第一項\n\n2. 第二項 a~b\n\n3. 第三項\n'
  const mm2 = buildModel(mm, src)
  assert.equal(mm2.nodes[1].type, 'orderedList')
  const nodes = clone(mm2.nodes)
  findText(nodes[1], '第二項').text = '第二項（改）'
  assert.equal(serializeDoc(mm, mm2, nodes), '# t\n\n1. 第一項\n\n2. 第二項（改）\n\n3. 第三項\n')
})

t('有序清單裡巢狀註解（marked 讀不出來）：退回原始碼區塊，仍零差異', () => {
  const src = '1. a\n2. 倉庫\n   <!-- @comment: 巢狀 -->\n3. c\n'
  const mm2 = buildModel(mm, src)
  assert.equal(mm2.nodes[0].type, 'rawBlock')
  assert.equal(serializeDoc(mm, mm2, clone(mm2.nodes)), src)
})

console.log(`\n${pass} passed`)
