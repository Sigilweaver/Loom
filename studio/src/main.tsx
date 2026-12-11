import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { initializePlatform } from '@platform'
import './index.css'

function render() {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

// Set up the platform before the first render. The keyring probe behind
// secure storage finishes later (see platform.capabilitiesReady); code that
// depends on it waits for it rather than holding up the window.
initializePlatform()
  .catch((error) => console.error('[Platform] Initialization failed:', error))
  .finally(render)
