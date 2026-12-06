import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import './styles.css'

const name = decodeURIComponent(location.pathname.replace(/^\/d\//, ''))
document.title = name + '｜草稿桌'
createRoot(document.getElementById('root')!).render(<App name={name} />)
