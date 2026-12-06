import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // 開發時把 API 轉給測試用的 server.py（8774），不要碰 8772 的現役那份
  server: { proxy: { '/api': 'http://127.0.0.1:8774' } },
})
