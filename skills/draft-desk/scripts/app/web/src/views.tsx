import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { useState } from 'react'
import { Comment, RawBlock } from './extensions.ts'

const AUTHOR: string = (window as unknown as { DRAFT_DESK_AUTHOR?: string }).DRAFT_DESK_AUTHOR ?? '使用者'

function CommentView({ node, deleteNode }: NodeViewProps) {
  return (
    <NodeViewWrapper className="note" contentEditable={false} data-testid="comment">
      <div className="note-head">
        <span className="note-avatar" aria-hidden="true">{AUTHOR.slice(0, 1)}</span>
        <span className="note-who">{AUTHOR} → Claude</span>
        <button type="button" className="note-del" title="刪除註解" aria-label="刪除註解" onClick={() => deleteNode()}>×</button>
      </div>
      <div className="note-text">{node.attrs.text}</div>
    </NodeViewWrapper>
  )
}

// 編輯器無法所見即所得的段落：顯示原始 Markdown，點了用純文字框改
function RawBlockView({ node, updateAttributes }: NodeViewProps) {
  const [editing, setEditing] = useState(false)
  const [val, setVal] = useState(node.attrs.raw as string)
  if (!editing)
    return (
      <NodeViewWrapper className="raw-block" contentEditable={false}>
        <div className="raw-label">原始 Markdown（點一下修改）</div>
        <pre onClick={() => { setVal(node.attrs.raw); setEditing(true) }}>{node.attrs.raw}</pre>
      </NodeViewWrapper>
    )
  const done = () => { setEditing(false); if (val !== node.attrs.raw) updateAttributes({ raw: val.replace(/\n+$/, '') }) }
  return (
    <NodeViewWrapper className="raw-block" contentEditable={false}>
      <textarea autoFocus value={val} rows={val.split('\n').length + 1}
        onChange={e => setVal(e.target.value)} onBlur={done}
        onKeyDown={e => { if (e.key === 'Escape') setEditing(false); e.stopPropagation() }} />
    </NodeViewWrapper>
  )
}

export const CommentWithView = Comment.extend({ addNodeView: () => ReactNodeViewRenderer(CommentView) })
export const RawBlockWithView = RawBlock.extend({ addNodeView: () => ReactNodeViewRenderer(RawBlockView) })
