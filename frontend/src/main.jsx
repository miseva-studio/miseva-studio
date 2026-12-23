import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './styles.css'
import './canvasExtra.css'
import { initUI } from './ui.js'
initUI()

createRoot(document.getElementById('root')).render(<App />)
