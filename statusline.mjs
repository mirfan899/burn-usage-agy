/** Antigravity CLI (`agy`) statusLine entrypoint for burn-usage-agy. */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { demoPayload, formatStatusline } from './burn.mjs'

const args = process.argv.slice(2)
const has = flag => args.includes(flag)
const valOf = flag => {
  const i = args.indexOf(flag)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null
}

const useColor = !has('--no-color')
const showFuse = !has('--no-fuse')
const colsArg = valOf('--cols')
const cols = colsArg ? Number(colsArg) : undefined

if (has('--demo')) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burn-usage-demo-'))
  try {
    process.stdout.write(
      formatStatusline(demoPayload(), {
        statePath: path.join(tmpDir, 'demo.json'),
        cols: cols || 100,
        useColor,
        showFuse,
      }) + '\n',
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
  process.exit(0)
}

let payload = {}
try {
  // Windows writers (including agy.exe) commonly emit a UTF-8 BOM on stdin;
  // JSON.parse throws on a leading BOM, so strip it before parsing.
  const raw = fs.readFileSync(0, 'utf8').replace(/^﻿/, '')
  const parsed = raw.trim() ? JSON.parse(raw) : {}
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed
} catch {
  payload = {}
}

try {
  process.stdout.write(formatStatusline(payload, { cols, useColor, showFuse }) + '\n')
} catch {
  process.stdout.write('burn-usage: waiting for session data\n')
}
