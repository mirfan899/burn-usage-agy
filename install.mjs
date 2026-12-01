/** Install or uninstall burn-usage-agy in ~/.gemini/antigravity-cli/settings.json. */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const defaultSettingsPath = () => path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json')

/** Resolve a Windows 8.3 space-free short path when available (avoids cmd /c quote escaping). */
export const winShortPath = targetPath => {
  const resolved = path.resolve(targetPath)
  if (process.platform !== 'win32' || !/\s/.test(resolved)) return resolved
  try {
    // Keep the leaf filename intact so lowercase `.mjs` is preserved for Node's ESM loader.
    const dir = path.dirname(resolved)
    const base = path.basename(resolved)
    const getShort = p =>
      execFileSync('cmd', ['/c', `for %I in ("${p}") do @echo %~sI`], {
        encoding: 'utf8',
        windowsHide: true,
        windowsVerbatimArguments: true,
      }).trim()
    const shortDir = getShort(dir)
    if (shortDir && !/\s/.test(shortDir) && !/\s/.test(base)) {
      return path.join(shortDir, base)
    }
    const shortFull = getShort(resolved)
    if (shortFull && !/\s/.test(shortFull)) return shortFull
  } catch {
    // Fall back to resolved path if 8.3 short names are disabled.
  }
  return resolved
}

export const formatCommand = (exePath, scriptPath) => {
  const exe = process.platform === 'win32' ? winShortPath(exePath) : exePath
  const script = process.platform === 'win32' ? winShortPath(scriptPath) : path.resolve(scriptPath)
  const q = s => (/\s/.test(s) ? `"${s}"` : s)
  return `${q(exe)} ${q(script)}`
}

export const install = (settingsPath, scriptPath, { replaceDefault = false } = {}) => {
  let data = {}
  if (fs.existsSync(settingsPath)) {
    data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`${settingsPath} must contain a JSON object`)
    }
  }
  const exe = process.execPath || 'node'
  data.statusLine = {
    type: 'command',
    command: formatCommand(exe, scriptPath),
    padding: 0,
    enabled: true,
    stack_with_default: !replaceDefault,
  }
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
  fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2) + '\n', 'utf8')
  return data
}

export const uninstall = settingsPath => {
  if (!fs.existsSync(settingsPath)) return false
  const data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  if (data && typeof data === 'object' && 'statusLine' in data) {
    delete data.statusLine
    fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2) + '\n', 'utf8')
    return true
  }
  return false
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const args = process.argv.slice(2)
  const si = args.indexOf('--settings')
  const settingsPath = si >= 0 && args[si + 1] ? path.resolve(args[si + 1]) : defaultSettingsPath()
  const replaceDefault = args.includes('--replace-default')
  const doUninstall = args.includes('--uninstall')

  const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'statusline.mjs')
  if (doUninstall) {
    const removed = uninstall(settingsPath)
    console.log(removed ? `Removed statusLine from ${settingsPath}` : `No statusLine entry in ${settingsPath}`)
  } else {
    const cfg = install(settingsPath, scriptPath, { replaceDefault })
    console.log(`Installed burn-usage-agy statusLine into ${settingsPath}:`)
    console.log(JSON.stringify(cfg.statusLine, null, 2))
  }
}
