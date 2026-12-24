// Pagina Musica del pannello nel server standalone: le stesse schermate della regia, compilate per il browser.
// La prepara scripts/prepara-standalone.sh.
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react()],
  build: { emptyOutDir: true, modulePreload: false, rollupOptions: { input: { index: resolve(import.meta.dirname, 'pannello.html') } } }
})
