import { Node, mergeAttributes } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'

export const COMMENT_RE = /^<!--\s*@comment:\s*([\s\S]*?)\s*-->$/

// 使用者留給 Claude 的註解。存成 HTML 註解，內文不可含 --> 或換行，否則會吃掉後面的 Markdown
export function cleanCommentText(s: string) {
  return s.replace(/--+/g, '—').replace(/\s+/g, ' ').trim()
}

export const Comment = Node.create({
  name: 'comment',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return { text: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'div[data-comment]', getAttrs: (el: HTMLElement) => ({ text: el.getAttribute('data-comment') || '' }) }]
  },
  renderHTML({ node, HTMLAttributes }: any) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-comment': node.attrs.text, class: 'note' }), node.attrs.text]
  },
  markdownTokenName: 'html',
  parseMarkdown: (token: any, helpers: any) => {
    const m = String(token.raw || '').trim().match(COMMENT_RE)
    if (!m) return null
    return helpers.createNode('comment', { text: m[1] })
  },
  renderMarkdown: (node: any) => `<!-- @comment: ${node.attrs.text} -->`,
} as any)

// 編輯器認不得、或一段原文解析成多個節點的內容：整段原文照存，畫面顯示成原始碼
export const RawBlock = Node.create({
  name: 'rawBlock',
  group: 'block',
  atom: true,
  addAttributes() {
    return { raw: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'pre[data-raw]', getAttrs: (el: HTMLElement) => ({ raw: el.textContent || '' }) }]
  },
  renderHTML({ node }: any) {
    return ['pre', { 'data-raw': '', class: 'raw-block' }, node.attrs.raw]
  },
  renderMarkdown: (node: any) => node.attrs.raw,
} as any)

export const extensions = [
  StarterKit.configure({ link: { openOnClick: false } }),
  TableKit,
  Comment,
  RawBlock,
]
