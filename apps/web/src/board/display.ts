import { useEffect, useState } from 'react'

const grids = ['off', 'broad', 'thin'] as const
const themes = ['system', 'light', 'dark'] as const
export type Grid = (typeof grids)[number]
export type Theme = (typeof themes)[number]

function usePreference<T extends string>(key: string, options: readonly T[], initial: T) {
  const [value, setValue] = useState(() => {
    try {
      const stored = localStorage.getItem(key)
      return options.find((option) => option === stored) ?? initial
    } catch {
      return initial
    }
  })
  function save(next: string) {
    const option = options.find((value) => value === next)
    if (!option) return
    setValue(option)
    try {
      localStorage.setItem(key, option)
    } catch {
      // The preference still applies in this tab.
    }
  }
  return [value, save] as const
}

export function useDisplay() {
  const [grid, setGrid] = usePreference('zort:grid', grids, 'thin')
  const [theme, setTheme] = usePreference('zort:theme', themes, 'system')
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const preference = matchMedia('(prefers-color-scheme: dark)')
    function update() {
      setSystemDark(preference.matches)
    }
    update()
    preference.addEventListener('change', update)
    return () => preference.removeEventListener('change', update)
  }, [])

  const colorMode = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
  useEffect(() => {
    document.documentElement.dataset.theme = colorMode
    return () => { delete document.documentElement.dataset.theme }
  }, [colorMode])

  return { grid, setGrid, theme, setTheme, colorMode }
}
