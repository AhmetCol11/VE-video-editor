import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './styles.css'
import { createRoot } from 'react-dom/client'
import App from './App'
import { restoreSession } from './store/editor'

void restoreSession()
createRoot(document.getElementById('root')!).render(<App />)
