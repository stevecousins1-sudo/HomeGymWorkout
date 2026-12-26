import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

// API responses used to be cached here, keyed by URL alone: they could be a day
// old, or belong to whoever was signed in before. lib/cache.js replaces it.
if ('caches' in window) caches.delete('api-cache').catch(() => {})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
