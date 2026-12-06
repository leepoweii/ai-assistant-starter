import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import type { JSONContent } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { useCallback, useEffect, useRef, useState } from 'react'
import { extensions, cleanCommentText } from './extensions.ts'
import { CommentWithView, RawBlockWithView } from './views.tsx'
import { buildModel, serializeDoc, type Model } from './blocks.ts'

// 解析／序列化用不含畫面的那組擴充；編輯器用換上 NodeView 的版本，節點名稱相同
const mm = new MarkdownManager({ extensions })
const editorExtensions = extensions.map(e => (e.name === 'comment' ? CommentWithView : e.name === 'rawBlock' ? RawBlockWithView : e))

const time = () => new Date().toLocaleTimeString('zh-TW', { hour12: false })

// 編輯器裡剛按 Enter 還沒打字的空段落不寫進檔案
const meaningful = (nodes: JSONContent[]) =>
  nodes.filter(n => !(n.type === 'paragraph' && !(n.content && n.content.length)))

export function App({ name }: { name: string }) {
  const api = '/api/doc?name=' + encodeURIComponent(name)
  const st = useRef({ model: null as Model | null, mtime: null as string | null, text: '', dirty: false, saving: false, loading: false })
  const saveTimer = useRef<number>()
  const [status, setStatus] = useState<{ text: string; dirty?: boolean }>({ text: '載入中…' })
  const [conflict, setConflict] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [note, setNote] = useState('')

  const editor = useEditor({
    extensions: editorExtensions,
    shouldRerenderOnTransaction: true,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    onUpdate: ({ transaction }) => {
      if (st.current.loading || !transaction.docChanged) return
      st.current.dirty = true
      setStatus({ text: '尚未儲存…', dirty: true })
      clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => save(), 800)
    },
  })

  const applyText = useCallback((ed: Editor, text: string, mtime: string) => {
    const model = buildModel(mm, text)
    Object.assign(st.current, { model, mtime, text, dirty: false })
    const { from, to } = ed.state.selection
    st.current.loading = true
    ed.commands.setContent({ type: 'doc', content: model.nodes.length ? model.nodes : [{ type: 'paragraph' }] }, { emitUpdate: false })
    st.current.loading = false
    // 外部改檔重載時，游標盡量留在原處
    const max = ed.state.doc.content.size
    try { ed.commands.setTextSelection({ from: Math.min(from, max), to: Math.min(to, max) }) } catch { /* 位置落在不能放游標的節點上就算了 */ }
  }, [])

  const load = useCallback(async () => {
    if (!editor) return
    const r = await fetch(api)
    if (!r.ok) { setStatus({ text: '找不到這份草稿', dirty: true }); return }
    const d = await r.json()
    applyText(editor, d.text, d.mtime)
    setConflict(false)
    setStatus({ text: '已載入' })
  }, [editor, api, applyText])

  const save = useCallback(async (force = false, manual = false) => {
    const s = st.current
    if (!editor || !s.model || s.saving) return
    clearTimeout(saveTimer.current)
    const text = serializeDoc(mm, s.model, meaningful(editor.getJSON().content ?? []))
    // 自動存檔沒變就不送；手動 ⌘S 一律送，確認寫入路徑真的走過
    if (text === s.text && !force && !manual) { s.dirty = false; setStatus({ text: '沒有變更' }); return }
    s.saving = true
    try {
      const r = await fetch(api, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, base_mtime: s.mtime, force }) })
      if (r.status === 409) { setConflict(true); setStatus({ text: '有衝突', dirty: true }); return }
      if (!r.ok) { setStatus({ text: '儲存失敗', dirty: true }); return }
      // 存完以新檔重建區塊對照，但不重設編輯器內容（不打斷正在打字的人）
      Object.assign(s, { mtime: (await r.json()).mtime, text, model: buildModel(mm, text) })
      // 送出期間又打了字：保持未存狀態，讓下一輪計時器再存
      const again = serializeDoc(mm, s.model!, meaningful(editor.getJSON().content ?? [])) !== text
      s.dirty = again
      setConflict(false)
      setStatus(again ? { text: '尚未儲存…', dirty: true } : { text: '已儲存 ' + time() })
      if (again) saveTimer.current = window.setTimeout(() => save(), 800)
    } finally { s.saving = false }
  }, [editor, api])

  useEffect(() => { load() }, [load])

  // 輪詢檔案：Claude 改完草稿，畫面自己更新；有沒存的修改就跳衝突提示，不蓋掉任何一方
  useEffect(() => {
    if (!editor) return
    const id = window.setInterval(async () => {
      const s = st.current
      if (document.hidden || s.saving || !s.model) return
      const r = await fetch(api); if (!r.ok) return
      const d = await r.json()
      if (d.mtime === s.mtime || s.saving) return
      if (s.dirty) { setConflict(true); setStatus({ text: '有衝突', dirty: true }); return }
      applyText(editor, d.text, d.mtime)
      setStatus({ text: '已更新（檔案有新版）' })
    }, 2000)
    return () => clearInterval(id)
  }, [editor, api, applyText])

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 's' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(false, true) } }
    const leave = (e: BeforeUnloadEvent) => { if (st.current.dirty) e.preventDefault() }
    window.addEventListener('keydown', key); window.addEventListener('beforeunload', leave)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('beforeunload', leave) }
  }, [save])

  // 註解插在游標所在的最上層區塊正下方（已有的註解之後），存回去就是 Claude 讀的那個位置
  const addComment = () => {
    const text = cleanCommentText(note)
    setNoteOpen(false); setNote('')
    if (!editor || !text) return
    const { doc, selection } = editor.state
    let i = Math.min(selection.$from.index(0), doc.childCount - 1) + 1
    while (i < doc.childCount && doc.child(i).type.name === 'comment') i++
    let pos = 0
    for (let k = 0; k < i; k++) pos += doc.child(k).nodeSize
    editor.chain().insertContentAt(pos, { type: 'comment', attrs: { text } }).run()
  }

  const btn = (label: string, title: string, run: () => void, active = false, cls = '') => (
    <button type="button" title={title} aria-pressed={active} className={'tb-btn' + (active ? ' on' : '') + (cls ? ' ' + cls : '')}
      onMouseDown={e => e.preventDefault()} onClick={run}>{label}</button>
  )
  const c = () => editor!.chain().focus()
  const inTable = editor?.isActive('table')
  const statusKind = conflict ? 'is-bad' : status.dirty ? '' : /^已儲存|^已更新/.test(status.text) ? 'is-good' : 'is-quiet'
  const sep = <span className="tb-sep" aria-hidden="true" />

  return (
    <>
      <header className="topbar">
        <a className="pw-eyebrow back" href="/">草稿桌</a>
        <span className="doc-name" title={name}>{name.replace(/\.md$/, '')}</span>
        <span id="status" className={'pw-pill status ' + statusKind + (status.dirty ? ' dirty' : '')} role="status">{status.text}</span>
      </header>
      {editor && (
        <div className="toolbar-wrap">
          <div className="toolbar" role="toolbar" aria-label="格式">
            {btn('B', '粗體（⌘B）', () => c().toggleBold().run(), editor.isActive('bold'), 'b')}
            {btn('I', '斜體（⌘I）', () => c().toggleItalic().run(), editor.isActive('italic'), 'i')}
            {sep}
            {btn('H2', '大標', () => c().toggleHeading({ level: 2 }).run(), editor.isActive('heading', { level: 2 }))}
            {btn('H3', '小標', () => c().toggleHeading({ level: 3 }).run(), editor.isActive('heading', { level: 3 }))}
            {sep}
            {btn('•', '項目清單', () => c().toggleBulletList().run(), editor.isActive('bulletList'))}
            {btn('1.', '編號清單', () => c().toggleOrderedList().run(), editor.isActive('orderedList'))}
            {btn('表格', '插入表格', () => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}
            {inTable && btn('+列', '下方加一列', () => c().addRowAfter().run())}
            {inTable && btn('+欄', '右邊加一欄', () => c().addColumnAfter().run())}
            {inTable && btn('−列', '刪除這一列', () => c().deleteRow().run())}
            {sep}
            {btn('💬 註解', '在這段下方留註解給 Claude', () => setNoteOpen(true), noteOpen, 'note-btn')}
          </div>
          {noteOpen && (
            <div className="note-pop">
              <div className="note-pop-label">留註解給 Claude（會放在游標所在段落下方）</div>
              <input autoFocus className="note-input" value={note} placeholder="想請 Claude 怎麼改？"
                onChange={e => setNote(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) addComment()
                  if (e.key === 'Escape') { setNoteOpen(false); setNote('') }
                }} />
              <div className="note-pop-hint">Enter 送出・Esc 取消</div>
            </div>
          )}
        </div>
      )}
      <div className={'conflict' + (conflict ? ' show' : '')} id="conflict" role="alert">
        <div className="conflict-text">
          <strong>這份草稿剛被改過</strong>
          <span>Claude（或別的視窗）改了檔案，你的修改還沒存。要用哪一版？</span>
        </div>
        <div className="conflict-actions">
          <button className="pw-btn" id="take-theirs" onClick={load}>載入新版（丟掉我的修改）</button>
          <button className="pw-btn" id="take-mine" onClick={() => save(true)}>用我的版本覆蓋</button>
        </div>
      </div>
      <main className="paper"><EditorContent editor={editor} /></main>
    </>
  )
}
