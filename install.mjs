/** Install or uninstall burn-usage-agy in ~/.gemini/antigravity-cli/settings.json. */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const defaultSettingsPath = () => path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json')

export const install = (settingsPath, scriptPath, { replaceDefault = false } = {}) => {
  let data = {}
  if (fs.existsSync(settingsPath)) {
    data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`${settingsPath} must contain a JSON object`)
    }
  }
  const exe = process.execPath || 'node'
  // On Windows, cmd /c strips outer quotes when a command starts with '"', breaking paths with spaces.
  const prefix = process.platform === 'win32' ? 'call ' : ''
  data.statusLine = {
    type: 'command',
    command: `${prefix}"${exe}" "${path.resolve(scriptPath)}"`,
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
