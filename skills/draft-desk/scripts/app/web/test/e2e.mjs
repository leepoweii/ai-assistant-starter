// 端對端驗收：真的開瀏覽器、真的打字、真的經 server.ts 寫檔與 git commit。
// 用法：node test/e2e.mjs <測試草稿資料夾> <原始 fixture>（伺服器要先在 8774 起好，指向該資料夾）
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const [ROOT, FIXTURE] = process.argv.slice(2)
const BASE = 'http://127.0.0.1:' + (process.env.E2E_PORT || '8775')
const DOC = 'e2e.md'
const FILE = `${ROOT}/${DOC}`
const sh = (...a) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8' })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = (...a) => console.log(...a)
let pass = 0, fail = 0
async function t(name, fn) {
  try { await fn(); pass++; log(`ok - ${name}`) } catch (e) { fail++; log(`NOT OK - ${name}\n   ${e.message.split('\n').join('\n   ')}`) }
}
// 等伺服器把這次頁面存檔 commit 掉，回傳最新一筆 commit 的作者與 diff
async function lastCommit(prevHead) {
  for (let i = 0; i < 50; i++) {
    const head = sh('rev-parse', 'HEAD').trim()
    if (head !== prevHead) return { head, author: sh('log', '-1', '--format=%an').trim(), diff: sh('show', '--format=', '-U0', 'HEAD', '--', DOC) }
    await sleep(100)
  }
  throw new Error('等不到新的 commit')
}
const changed = diff => diff.split('\n').filter(l => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l))
async function saved(page) { await page.waitForFunction(() => /已儲存/.test(document.getElementById('status').textContent), null, { timeout: 5000 }) }
// 在編輯器裡選取某段文字（等同使用者用滑鼠選字），之後 keyboard.type 會取代它
async function selectText(page, needle) {
  const ok = await page.evaluate(needle => {
    const root = document.querySelector('.tiptap')
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n; (n = w.nextNode());) {
      const i = n.data.indexOf(needle)
      if (i >= 0) {
        const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + needle.length)
        const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true
      }
    }
    return false
  }, needle)
  assert.ok(ok, '畫面上找不到：' + needle)
  await sleep(50)
}

copyFileSync(FIXTURE, FILE)
await sleep(2500) // 讓伺服器把新檔收成「外部修改」commit
const original = readFileSync(FILE, 'utf8')

// 本機已下載的瀏覽器版本可能和套件預期的不同；PW_CHROMIUM 可指定執行檔
const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {})
const page = await browser.newPage()
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
await page.goto(`${BASE}/d/${encodeURIComponent(DOC)}`)
await page.waitForFunction(() => document.getElementById('status').textContent === '已載入')
await page.locator('.tiptap').click({ position: { x: 5, y: 5 } })

await t('畫面有表格、多層清單、程式碼區塊、註解', async () => {
  assert.ok(await page.locator('.tiptap table').count() >= 1)
  assert.ok(await page.locator('.tiptap li li, .tiptap li [data-testid=comment]').count() >= 1)
  assert.ok(await page.locator('.tiptap pre code').count() >= 1)
  assert.equal(await page.locator('[data-testid=comment]').count(), 7)
  assert.equal(await page.locator('.raw-block').count(), 0)
})

await t('零差異：載入後不改字，⌘S 存檔，cmp 與原檔相同', async () => {
  const head = sh('rev-parse', 'HEAD').trim()
  await page.keyboard.press('Meta+s')
  await saved(page)
  execFileSync('cmp', [FILE, FIXTURE])
  assert.equal(sh('rev-parse', 'HEAD').trim(), head, '沒改字卻產生了 commit')
})

await t('局部改動：段落改一個字，git diff 只出現那一行，作者是「測試者（頁面）」', async () => {
  const head = sh('rev-parse', 'HEAD').trim()
  await selectText(page, '很高')
  await page.keyboard.type('極高')
  await saved(page)
  const c = await lastCommit(head)
  log(c.diff.trim().split('\n').map(l => '     ' + l).join('\n'))
  assert.equal(c.author, '測試者（頁面）')
  const ch = changed(c.diff)
  assert.equal(ch.length, 2, '應該剛好一行刪、一行加')
  assert.ok(ch[1].includes('接受度極高'))
})

await t('局部改動：表格一格、巢狀清單一項各改一個詞，各只動一行', async () => {
  for (const [needle, repl] of [['約一次現場重現', '約兩次現場重現'], ['業務不能看到成本', '業務不能看到進貨成本']]) {
    const head = sh('rev-parse', 'HEAD').trim()
    await selectText(page, needle)
    await page.keyboard.type(repl)
    await saved(page)
    const ch = changed((await lastCommit(head)).diff)
    assert.equal(ch.length, 2, `${needle}：改了 ${ch.length} 行\n${ch.join('\n')}`)
    assert.ok(ch[1].includes(repl))
  }
})

await t('註解：新增一則，檔案在那段正下方多一行，其他行不變', async () => {
  const head = sh('rev-parse', 'HEAD').trim()
  await selectText(page, '印出來的條碼都要人工掃描測試')
  await page.getByRole('button', { name: '💬 註解' }).click()
  await page.locator('.note-input').fill('這段補一張示意圖 --> 測試跳脫')
  await page.locator('.note-input').press('Enter')
  await saved(page)
  const c = await lastCommit(head)
  const ch = changed(c.diff)
  log('     ' + ch.join('\n     '))
  assert.deepEqual(ch, ['+<!-- @comment: 這段補一張示意圖 —> 測試跳脫 -->'])
  const lines = readFileSync(FILE, 'utf8').split('\n')
  const i = lines.findIndex(l => l.startsWith('印出來的條碼都要人工掃描測試'))
  assert.equal(lines[i + 1], '<!-- @comment: 這段補一張示意圖 —> 測試跳脫 -->')
})

await t('註解：刪除一則，檔案只少那一行', async () => {
  const head = sh('rev-parse', 'HEAD').trim()
  await page.locator('[data-testid=comment]', { hasText: '第一則' }).getByRole('button', { name: '刪除註解' }).click()
  await saved(page)
  assert.deepEqual(changed((await lastCommit(head)).diff), ['-<!-- @comment: 第一則 -->'])
})

await t('外部改檔：頁面 2 秒內更新，git 記成「外部修改」', async () => {
  await page.locator('.tiptap').evaluate(el => el.blur())
  const head = sh('rev-parse', 'HEAD').trim()
  const now = readFileSync(FILE, 'utf8')
  writeFileSync(FILE, now.replace('### 類似案例', '### 類似案例（Claude 改的）'))
  const t0 = Date.now()
  await page.getByText('類似案例（Claude 改的）').waitFor({ timeout: 3000 })
  const ms = Date.now() - t0
  log(`     畫面更新耗時 ${ms} ms`)
  assert.ok(ms <= 2500, `花了 ${ms} ms`)
  const c = await lastCommit(head)
  assert.equal(c.author, '外部修改')
  assert.equal(changed(c.diff).length, 2)
})

await t('外部改檔＋有未存修改：跳衝突提示，選「載入新版」後內容是外部版本', async () => {
  await selectText(page, '條碼偶爾印不出來')
  await page.keyboard.type('條碼常常印不出來')
  const now = readFileSync(FILE, 'utf8')
  const theirs = now.replace('## 待確認', '## 待確認（外部）')
  writeFileSync(FILE, theirs)
  await page.locator('#conflict.show').waitFor({ timeout: 4000 })
  assert.equal(readFileSync(FILE, 'utf8'), theirs, '衝突時不應覆蓋外部版本')
  await page.locator('#take-theirs').click()
  await page.getByText('待確認（外部）').waitFor({ timeout: 2000 })
  assert.equal(await page.getByText('條碼常常印不出來').count(), 0)
  await page.locator('.tiptap').evaluate(el => el.blur())
  await page.keyboard.press('Meta+s'); await saved(page)
  assert.equal(readFileSync(FILE, 'utf8'), theirs, '載入新版後原樣存檔應零差異')
})

// 衝突那一步的 409 是預期的
await t('頁面沒有錯誤訊息', async () => assert.deepEqual(errors.filter(e => !e.includes('409')), []))

await page.screenshot({ path: `${ROOT}/../e2e-desktop.png`, fullPage: false })
await page.setViewportSize({ width: 390, height: 844 })
await t('手機寬度沒有水平捲動', async () => {
  const w = await page.evaluate(() => document.documentElement.scrollWidth)
  assert.ok(w <= 390, `scrollWidth=${w}`)
})
await page.screenshot({ path: `${ROOT}/../e2e-mobile.png` })
await browser.close()
log(`\n${pass} passed, ${fail} failed`)
log('git log：\n' + sh('log', '--format=  %h %an｜%s', '-12'))
process.exit(fail ? 1 : 0)
