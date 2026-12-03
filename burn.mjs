/** Pure Deck-style math, pace tracking, and ANSI rendering for burn-usage-agy. */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Deck palette (matching mirfan899/burn-usage hooks/register.tsx)
export const OK = { fill: [93, 202, 165], on: [4, 52, 44] }       // #5DCAA5 on #04342C
export const WARN = { fill: [235, 168, 58], on: [65, 36, 2] }     // #EBA83A on #412402
export const HOT = { fill: [226, 112, 111], on: [80, 19, 19] }    // #E2706F on #501313
export const PURPLE = { fill: [156, 149, 236], on: [38, 33, 92] } // #9C95EC on #26215C
export const OTHER = { fill: [119, 117, 111], on: [242, 240, 234] }

export const TIER_COLORS = {
  haiku: OK,
  low: OK,
  flash: OK,
  sonnet: PURPLE,
  medium: PURPLE,
  hydrogen: PURPLE,
  argon: PURPLE,
  opus: WARN,
  high: WARN,
  xhigh: WARN,
  max: WARN,
  pro: WARN,
  ultra: WARN,
  other: OTHER,
}

const TRACK_BG = [43, 42, 40]   // #2b2a28
const MUTED = [154, 152, 147]   // #9a9893
const TEXT = [232, 230, 225]    // #e8e6e1
const GOLD = [194, 168, 126]    // #c2a87e
const ORANGE = [232, 131, 58]   // #e8833a
const RED = [229, 72, 77]       // #e5484d
const YELLOW = [255, 209, 102]  // #ffd166
const WHITE = [255, 244, 224]   // #fff4e0

const LABEL_W = 14
const RIGHT_W = 14
const EIGHTHS = ' ▁▂▃▄▅▆▇█'
const RESET = '\x1b[0m'

const fg = ([r, g, b]) => `\x1b[38;2;${r};${g};${b}m`
const bg = ([r, g, b]) => `\x1b[48;2;${r};${g};${b}m`

// --- Deck math (from mirfan899/burn-usage hooks/burn.ts) ------------------

/** Circle glyph that fills with percentage: ○ ◔ ◑ ◕ ●. */
export const phase = p => '○◔◑◕●'.charAt(Math.min(4, Math.max(0, Math.floor((p + 12.5) / 25))))

/** `124k`, `1M`, `1.5M`: tokens, no trailing zero. */
export const fmtK = n => {
  const v = Math.max(0, Number(n) || 0)
  return v >= 1_000_000 ? `${+(v / 1_000_000).toFixed(1)}M` : v >= 1000 ? `${Math.round(v / 1000)}k` : String(Math.round(v))
}

/** `842`, `84k`, `1.2M`. */
export const tokenCount = n => {
  const v = Math.max(0, Number(n) || 0)
  return v < 1000 ? `${Math.round(v)}` : v < 1e6 ? `${Math.round(v / 1000)}k` : `${(v / 1e6).toFixed(1)}M`
}

/** `45m`, `2h15m`, `3d 5h`: span for 'out in ~...'. */
export const fmtDur = ms => {
  const m = Math.max(1, Math.round(ms / 60_000))
  if (m >= 48 * 60) {
    const hr = Math.round((m % 1440) / 60)
    return `${Math.floor(m / 1440)}d${hr ? ` ${hr}h` : ''}`
  }
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? `${m % 60}m` : ''}`
}

export const parseIsoMs = iso => {
  if (!iso) return null
  const ms = Date.parse(String(iso).trim())
  return Number.isFinite(ms) ? ms : null
}

/** `2:14:09`, or `3d 5h 12m` from a day out. */
export const clockLeft = (resetMs, nowMs, resetInSeconds = null) => {
  let s
  if (resetInSeconds !== null && resetInSeconds !== undefined && Number.isFinite(Number(resetInSeconds))) {
    s = Math.max(0, Math.floor(Number(resetInSeconds)))
  } else if (resetMs !== null && Number.isFinite(resetMs)) {
    s = Math.max(0, Math.floor((resetMs - nowMs) / 1000))
  } else {
    return ''
  }
  const d = Math.floor(s / 86400)
  const hr = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  s = s % 60
  if (d > 0) return `${d}d ${hr}h ${String(m).padStart(2, '0')}m`
  return `${hr}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** Percent per millisecond over `spanMs` (1h for session, 24h for weekly); null with too little history. */
export const burnPerMs = (history, key, nowMs, spanMs) => {
  const list = history.filter(x => nowMs - x.t <= spanMs && typeof x[key] === 'number' && x[key] >= 0)
  if (list.length < 2) return null
  const a = list[0]
  const b = list[list.length - 1]
  const gap = b.t - a.t
  if (gap < 5 * 60_000 || b[key] < a[key]) return null
  return (b[key] - a[key]) / gap
}

/** Where a window lands when it resets at the current pace; `outInMs` when it fills up first. */
export const pace = (percent, resetMs, perMs, nowMs) => {
  if (!perMs || resetMs === null) return null
  const left = resetMs - nowMs
  if (!(left > 0)) return null
  const atReset = Math.min(999, percent + perMs * left)
  return { atReset, outInMs: atReset > 100 ? Math.max(0, (100 - percent) / perMs) : null }
}

export const modelFamily = id => {
  const low = String(id || '').toLowerCase()
  for (const k of ['opus', 'sonnet', 'haiku', 'xhigh', 'high', 'medium', 'low', 'flash', 'hydrogen', 'argon', 'pro', 'ultra']) {
    if (low.includes(k)) return k
  }
  return 'other'
}

export const formatModelName = modelObj => {
  const name =
    modelObj && typeof modelObj === 'object'
      ? String(modelObj.display_name || modelObj.id || 'Model')
      : String(modelObj || 'Model')
  if (name.length <= LABEL_W) return name
  return name
    .replace(/^Gemini\s+/i, 'Gem ')
    .replace('Hydrogen', 'H')
    .replace('Argon', 'Ar')
    .replace('Carbon', 'C')
    .replace('(Medium)', '(Med)')
    .replace('(XHigh)', '(XH)')
    .replace('(High)', '(Hi)')
    .replace('(Low)', '(Lo)')
    .slice(0, LABEL_W)
}

export const formatQuotaLabel = (bucket, resetMs, nowMs, resetInSec) => {
  const b = bucket.toLowerCase()
  const leftSec =
    resetInSec !== null && resetInSec !== undefined
      ? Number(resetInSec)
      : resetMs !== null
        ? Math.max(0, (resetMs - nowMs) / 1000)
        : null
  const isWeekly = b.includes('week') || b.includes('7d') || (leftSec !== null && leftSec > 12 * 3600)
  const is5h = b.includes('5h') || b.includes('session') || b.includes('five')

  if (is5h) return { label: 'Session · 5h', tag: '5h', spanMs: 3_600_000 }
  if (isWeekly) {
    const prefix = bucket.replace(/[-_]*(weekly|7d)$/i, '').replace(/^[-_ ]+|[-_ ]+$/g, '')
    if (!prefix || prefix.toLowerCase() === 'gemini') {
      return { label: 'Weekly · 7d', tag: '7d', spanMs: 24 * 3_600_000 }
    }
    const tag = prefix.slice(0, 6).replace(/^./, c => c.toUpperCase())
    return { label: `Weekly · ${tag}`.slice(0, LABEL_W), tag, spanMs: 24 * 3_600_000 }
  }
  const clean = bucket.replace(/[_-]+/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase())
  return { label: clean.slice(0, LABEL_W), tag: clean.slice(0, 6), spanMs: 3_600_000 }
}

// --- Persistent state for pace & per-model session share ------------------

export const defaultStatePath = () =>
  process.env.BURN_USAGE_STATE_FILE || path.join(os.homedir(), '.gemini', 'antigravity-cli', 'burn-usage-state.json')

const loadState = filePath => {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    }
  } catch {
    // ignore corrupt state
  }
  return {}
}

const saveState = (filePath, state) => {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const tmp = `${filePath}.tmp.${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf8')
    fs.renameSync(tmp, filePath)
  } catch {
    // ignore write failures so statusLine never fails
  }
}

export const updateModelTally = (state, sessionId, modelKey, totalIn, totalOut) => {
  if (!state.session || state.session.id !== sessionId) {
    state.session = { id: sessionId, lastIn: 0, lastOut: 0, models: {} }
  }
  const sess = state.session
  let dIn = totalIn - (Number(sess.lastIn) || 0)
  let dOut = totalOut - (Number(sess.lastOut) || 0)
  if (dIn < 0 || dOut < 0) {
    dIn = totalIn
    dOut = totalOut
  }
  sess.lastIn = totalIn
  sess.lastOut = totalOut

  sess.models = sess.models || {}
  if (!sess.models[modelKey]) sess.models[modelKey] = { in: 0, out: 0 }
  const cur = sess.models[modelKey]

  const existingTotal = Object.values(sess.models).reduce((n, m) => n + (m.in || 0) + (m.out || 0), 0)
  if (dIn > 0 || dOut > 0) {
    cur.in = (cur.in || 0) + dIn
    cur.out = (cur.out || 0) + dOut
  } else if (totalIn + totalOut > 0 && existingTotal === 0) {
    cur.in = totalIn
    cur.out = totalOut
  }

  const allTotal = Object.values(sess.models).reduce((n, m) => n + (m.in || 0) + (m.out || 0), 0)
  const share = allTotal > 0 ? (cur.in + cur.out) / allTotal : 0
  return { inTokens: cur.in, outTokens: cur.out, share }
}

// --- ANSI rendering -------------------------------------------------------

const mix = (a, b, t) => {
  const k = Math.max(0, Math.min(1, t))
  return [
    Math.round(a[0] * (1 - k) + b[0] * k),
    Math.round(a[1] * (1 - k) + b[1] * k),
    Math.round(a[2] * (1 - k) + b[2] * k),
  ]
}

export const renderFuseLines = (barW, fraction, nowSec, useColor) => {
  const filled = Math.max(1, Math.min(barW, Math.round(fraction * barW)))
  const heat = Math.max(0, Math.min(1, fraction))
  const labelColor = heat > 0.75 ? RED : heat > 0.45 ? ORANGE : GOLD
  const rows = []

  for (let y = 0; y < 3; y++) {
    let line = y === 2 ? 'USAGE ' : '      '
    if (useColor && y === 2) line = `\x1b[1m${fg(labelColor)}${line}${RESET}`

    for (let x = 0; x < barW; x++) {
      if (y === 2) {
        if (x < filled) {
          const along = filled <= 1 ? 1 : x / (filled - 1)
          const fgC = x === filled - 1 ? WHITE : mix(GOLD, mix(ORANGE, RED, Math.max(0, (heat - 0.5) * 2)), along)
          line += useColor ? `${fg(fgC)}█${RESET}` : '█'
        } else {
          line += useColor ? `${fg([60, 56, 52])}░${RESET}` : '░'
        }
      } else {
        if (x >= filled) {
          line += ' '
          continue
        }
        const lead = 1 - Math.min(1, (filled - 1 - x) / Math.max(4, filled * 0.6))
        const wob = 0.5 + 0.25 * Math.sin(nowSec * 9.1 + x * 1.7) + 0.25 * Math.sin(nowSec * 5.3 - x * 2.9)
        const hPx = 16 * Math.min(1, (0.35 + 0.4 * heat + 0.45 * lead) * (0.35 + 0.9 * wob))
        const fromBottom = 1 - y
        const eighths = Math.max(0, Math.min(8, Math.round(hPx - fromBottom * 8)))
        if (eighths > 0) {
          const ch = EIGHTHS[eighths]
          const c = y === 1 ? mix(YELLOW, ORANGE, 0.5) : mix(ORANGE, RED, 0.5)
          line += useColor ? `${fg(c)}${ch}${RESET}` : ch
        } else {
          line += ' '
        }
      }
    }
    rows.push(line)
  }
  return rows
}

export const renderRow = (glyph, glyphColor, label, text, pctVal, colors, right, barW, useColor) => {
  const inner = (' ' + text + ' ').slice(0, barW).padEnd(barW)
  const f = Math.max(0, Math.min(barW, Math.round((barW * Math.max(0, pctVal)) / 100)))
  const lbl = label.slice(0, LABEL_W).padEnd(LABEL_W)
  const rgt = right.slice(0, RIGHT_W).padStart(RIGHT_W)

  if (!useColor) {
    return `${glyph} ${lbl} [${inner}] ${rgt}`.trimEnd()
  }

  const barFilled = f > 0 ? `\x1b[1m${fg(colors.on)}${bg(colors.fill)}${inner.slice(0, f)}${RESET}` : ''
  const barEmpty = f < barW ? `${fg(MUTED)}${bg(TRACK_BG)}${inner.slice(f)}${RESET}` : ''
  return `${fg(glyphColor)}${glyph}${RESET} ${fg(TEXT)}${lbl}${RESET} ${barFilled}${barEmpty} ${fg(MUTED)}${rgt}${RESET}`
}

export const detectColumns = (state, nowMs) => {
  if (process.stdout.columns) return process.stdout.columns
  if (process.stderr.columns) return process.stderr.columns
  if (process.env.COLUMNS && Number(process.env.COLUMNS) > 0) return Number(process.env.COLUMNS)
  if (state && state.termCols && nowMs - (state.termColsAt || 0) < 2000) return state.termCols
  let cols = 0
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('mode', ['con'], { encoding: 'utf8', windowsHide: true, timeout: 400 })
      const m = /Columns:\s*(\d+)/i.exec(r.stdout || '')
      if (m) cols = Number(m[1])
    } else {
      const r = spawnSync('sh', ['-c', 'tput cols 2>/dev/null || stty size </dev/tty 2>/dev/null | cut -d" " -f2'], {
        encoding: 'utf8',
        timeout: 400,
      })
      const v = Number((r.stdout || '').trim())
      if (Number.isFinite(v) && v > 0) cols = v
    }
  } catch {
    // ignore
  }
  if (cols > 0 && state) {
    state.termCols = cols
    state.termColsAt = nowMs
  }
  return cols || 100
}

export const formatStatusline = (payload, opts = {}) => {
  const nowMs = opts.nowMs ?? Date.now()
  const useColor = opts.useColor ?? true
  const showFuse = opts.showFuse ?? true
  const statePath = opts.statePath ?? defaultStatePath()

  const state = loadState(statePath)
  const cols = opts.cols ?? Math.max(50, detectColumns(state, nowMs))
  // Deck bar scales with the real terminal width instead of flatlining once wide;
  // previously capped at 48 cols, so a wide terminal left most of the row blank.
  const barW = Math.max(24, Math.min(120, Math.floor((cols - 20) * 0.5)))
  const history = Array.isArray(state.history)
    ? state.history.filter(x => x && typeof x === 'object' && nowMs - x.t <= 24 * 3_600_000)
    : []

  const deckRows = []

  // 1. Context row
  const cw = (payload && payload.context_window) || {}
  let ctxPct = cw.used_percentage
  const ctxSize = Number(cw.context_window_size) || 0
  const cur = cw.current_usage || {}
  let curTokens =
    (Number(cur.input_tokens) || 0) +
    (Number(cur.output_tokens) || 0) +
    (Number(cur.cache_read_input_tokens) || 0) +
    (Number(cur.cache_creation_input_tokens) || 0)
  if (curTokens <= 0 && ctxPct !== null && ctxPct !== undefined && ctxSize > 0) {
    curTokens = Math.round((Number(ctxPct) * ctxSize) / 100)
  }
  if ((ctxPct === null || ctxPct === undefined) && ctxSize > 0 && curTokens > 0) {
    ctxPct = (100 * curTokens) / ctxSize
  }

  let ctxHeat = 0
  if (ctxPct === null || ctxPct === undefined || ctxSize <= 0) {
    deckRows.push(renderRow('●', MUTED, 'Context', 'no reading yet', 0, PURPLE, '', barW, useColor))
  } else {
    const p = Math.max(0, Math.min(100, Number(ctxPct)))
    const c = p >= 85 ? HOT : p >= 60 ? WARN : PURPLE
    const g = p >= 85 ? '!' : phase(p)
    const txt = `${fmtK(curTokens)} / ${fmtK(ctxSize)}${p >= 60 ? ' · /compact' : ''}`
    deckRows.push(renderRow(g, c.fill, 'Context', txt, p, c, `${Math.round(p)}%`, barW, useColor))
    ctxHeat = p / 100
  }

  // 2. Quota rows
  const quota = (payload && payload.quota) || {}
  const histEntry = { t: nowMs }
  let maxQuotaHeat = 0

  if (quota && typeof quota === 'object' && !Array.isArray(quota)) {
    const entries = Object.entries(quota).sort(([ka, va], [kb, vb]) => {
      const sa = va && typeof va === 'object' ? va.reset_in_seconds : null
      const sb = vb && typeof vb === 'object' ? vb.reset_in_seconds : null
      const ra = ka.toLowerCase().includes('5h') || ka.toLowerCase().includes('session') || (sa !== null && sa !== undefined && sa <= 12 * 3600) ? 0 : 1
      const rb = kb.toLowerCase().includes('5h') || kb.toLowerCase().includes('session') || (sb !== null && sb !== undefined && sb <= 12 * 3600) ? 0 : 1
      return ra - rb || ka.localeCompare(kb)
    })

    for (const [bucket, info] of entries) {
      if (!info || typeof info !== 'object' || info.remaining_fraction === null || info.remaining_fraction === undefined) continue
      const rem = Math.max(0, Math.min(1, Number(info.remaining_fraction)))
      const usedPct = (1 - rem) * 100
      maxQuotaHeat = Math.max(maxQuotaHeat, usedPct / 100)
      histEntry[bucket] = usedPct

      const resetInSec = info.reset_in_seconds ?? null
      let resetMs = parseIsoMs(info.reset_time)
      if (resetMs === null && resetInSec !== null) resetMs = nowMs + Number(resetInSec) * 1000

      const { label, tag, spanMs } = formatQuotaLabel(bucket, resetMs, nowMs, resetInSec)
      const perMs = burnPerMs(history, bucket, nowMs, spanMs)
      const at = pace(usedPct, resetMs, perMs, nowMs)
      const outTxt = at && at.outInMs !== null ? `out in ~${fmtDur(at.outInMs)}` : ''
      const resetTxt = at && !outTxt && at.atReset >= usedPct + 1 ? `~${Math.round(at.atReset)}% at reset` : ''
      const stateLvl = usedPct >= 80 ? 'hot' : usedPct >= 50 || (outTxt && usedPct >= 40) ? 'warn' : 'ok'
      const c = stateLvl === 'hot' ? HOT : stateLvl === 'warn' ? WARN : OK
      const glyph = stateLvl === 'hot' ? '!' : stateLvl === 'warn' ? '◑' : '◔'
      const barTxt = `${tag} · ${Math.round(usedPct)}% · ${outTxt || resetTxt || 'used'}`
      const leftStr = clockLeft(resetMs, nowMs, resetInSec)
      deckRows.push(renderRow(glyph, c.fill, label, barTxt, Math.min(100, usedPct), c, leftStr ? `in ${leftStr}` : '', barW, useColor))
    }
  }

  if (Object.keys(histEntry).length > 1) {
    const prev = history[history.length - 1]
    const moved = !prev || nowMs - prev.t >= 20_000 || Object.keys(histEntry).some(k => k !== 't' && Math.abs((histEntry[k] ?? -1) - (prev[k] ?? -1)) >= 0.05)
    if (moved) history.push(histEntry)
  }
  state.history = history.slice(-1000)

  // 3. Current model row
  const modelObj = payload && payload.model
  const modelLabel = formatModelName(modelObj)
  const modelId =
    modelObj && typeof modelObj === 'object'
      ? String(modelObj.id || modelObj.display_name || modelLabel)
      : String(modelObj || 'model')
  const totIn = Number(cw.total_input_tokens) || 0
  const totOut = Number(cw.total_output_tokens) || 0
  const sessionId = String((payload && payload.session_id) || 'default')
  const { inTokens, outTokens, share } = updateModelTally(state, sessionId, modelId, totIn, totOut)
  saveState(statePath, state)

  const tierC = TIER_COLORS[modelFamily(modelId)] || OTHER
  if (inTokens === 0 && outTokens === 0) {
    deckRows.push(renderRow('●', MUTED, modelLabel, 'no turns yet', 0, tierC, '', barW, useColor))
  } else {
    const sharePct = share * 100
    deckRows.push(
      renderRow(
        phase(sharePct),
        tierC.fill,
        modelLabel,
        `${tokenCount(inTokens)} in · ${tokenCount(outTokens)} out`,
        sharePct,
        tierC,
        `${Math.round(sharePct)}%`,
        barW,
        useColor,
      ),
    )
  }

  // Full-width left fuse bar pushing Deck rows flush to the right (matching register.tsx)
  const deckW = 2 + LABEL_W + 1 + barW + 1 + RIGHT_W
  const availFuse = cols - 6 - 2 - deckW - 2
  if (showFuse && availFuse >= 12) {
    const w = Math.min(160, availFuse)
    const fuseLines = renderFuseLines(w, Math.max(0.05, Math.max(ctxHeat, maxQuotaHeat)), nowMs / 1000, useColor)
    const padTop = Math.max(0, deckRows.length - fuseLines.length)
    const blank = ' '.repeat(6 + w)
    const padded = [...Array(padTop).fill(blank), ...fuseLines]
    const gapRight = Math.max(0, cols - 2 - (6 + w + 2 + deckW))
    const rightPad = ' '.repeat(gapRight)
    return deckRows.map((r, i) => `${padded[i] ?? blank}  ${rightPad}${r}`).join('\n')
  }

  return deckRows.join('\n')
}

export const demoPayload = () => ({
  session_id: 'demo-session',
  model: { id: 'gemini-4-hydrogen-high', display_name: 'Gemini 4 Hydrogen (High)', effort: 'high' },
  context_window: {
    total_input_tokens: 184_200,
    total_output_tokens: 24_600,
    context_window_size: 1_048_576,
    used_percentage: 19.9,
    current_usage: { input_tokens: 142_000, output_tokens: 12_400, cache_read_input_tokens: 54_000 },
  },
  quota: {
    'gemini-5h': { remaining_fraction: 0.69, reset_in_seconds: 8049 },
    'gemini-weekly': { remaining_fraction: 0.36, reset_in_seconds: 277_920 },
  },
})
