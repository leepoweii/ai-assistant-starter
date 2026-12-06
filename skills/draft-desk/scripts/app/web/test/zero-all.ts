import { MarkdownManager } from '@tiptap/markdown'
import { extensions } from '../src/extensions.ts'
import { buildModel, serializeDoc } from '../src/blocks.ts'
import { readFileSync } from 'node:fs'
const mm = new MarkdownManager({ extensions })
let bad = 0
for (const f of process.argv.slice(2)) {
  const text = readFileSync(f, 'utf8'); const m = buildModel(mm, text)
  const ok = serializeDoc(mm, m, JSON.parse(JSON.stringify(m.nodes))) === text
  if (!ok) bad++
  console.log(ok ? 'ok ' : 'BAD', f.split('/').pop(), `units=${m.units.length} raw=${m.nodes.filter(n => n.type === 'rawBlock').length}`)
}
process.exit(bad ? 1 : 0)
