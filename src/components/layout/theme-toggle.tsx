"use client"

import { useTheme } from "next-themes"
import { Label } from "@/components/ui/label"

export function ThemeToggle() {
  const { setTheme, theme } = useTheme()
  return (
    <div className="flex items-center gap-3">
      <Label htmlFor="theme-choice">Theme</Label>
      <select
        id="theme-choice"
        aria-label="Choose color theme"
        className="min-h-11 rounded-[var(--radius-md)] border border-border bg-surface px-3 text-sm text-foreground transition-colors duration-[var(--duration-fast)] ease-[var(--ease-standard)] focus-visible:outline-none"
        value={theme ?? "dark"}
        onChange={(event) => setTheme(event.target.value)}
      >
        <option value="light">Light</option>
        <option value="dark">Dark</option>
        <option value="system">System</option>
      </select>
    </div>
  )
}
