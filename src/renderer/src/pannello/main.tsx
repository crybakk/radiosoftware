import './ponteWeb'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PaginaMusica } from './PaginaMusica'
import '../styles.css'
import './pannello.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PaginaMusica />
  </StrictMode>
)
