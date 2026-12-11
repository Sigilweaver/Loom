import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { initializePlatform } from '@platform'
import { ServerStartupGate } from './components/shell/ServerStartupGate'
import { ThemeProvider } from './contexts/ThemeContext'
import { useSettingsStore } from '@state/settingsStore'
import './index.css'

function render() {
  // Settings first, so the startup screen has the user's theme and the
  // Server URL resolves against their execution mode. App loads them again.
  void useSettingsStore.getState().loadSettings()
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ThemeProvider>
        <ServerStartupGate>
          <App />
        </ServerStartupGate>
      </ThemeProvider>
    </React.StrictMode>,
  )
}

// Set up the platform before the first render. The keyring probe behind
// secure storage finishes later (see platform.capabilitiesReady); code that
// depends on it waits for it rather than holding up the window.
initializePlatform()
  .catch((error) => console.error('[Platform] Initialization failed:', error))
  .finally(render)
