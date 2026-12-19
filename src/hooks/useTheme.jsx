import { createContext, useContext, useEffect, useState } from 'react'

const THEME_KEY = 'qvm-theme'
const ThemeContext = createContext({ theme: 'dark', toggle: () => {} })

function readTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    /* A blocked store just keeps the dark default. */
  }
  return 'dark'
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme)
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.content = theme === 'dark' ? '#161417' : '#f8f7f5'
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    /* The page still switches if storage is blocked. */
  }
}

export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(readTheme)

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  const toggle = () => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))

  return <ThemeContext.Provider value={{ theme, toggle }}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  return useContext(ThemeContext)
}
