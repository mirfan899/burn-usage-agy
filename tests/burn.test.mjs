import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { burnPerMs, clockLeft, fmtDur, fmtK, formatStatusline, pace, phase, tokenCount } from '../burn.mjs'
import { formatCommand, install, uninstall } from '../install.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('burn-usage-agy', () => {
  test('phase matches burn.ts', () => {
    assert.equal([0, 10, 20, 50, 70, 90, 100].map(phase).join(''), '○○◔◑◕●●')
  })

  test('token formatting matches Deck', () => {
    assert.equal(fmtK(842), '842')
    assert.equal(fmtK(124_000), '124k')
    assert.equal(fmtK(1_000_000), '1M')
    assert.equal(fmtK(1_500_000), '1.5M')
    assert.equal(tokenCount(1_200_000), '1.2M')
  })

  test('countdown and duration formatting', () => {
    assert.equal(clockLeft(null, 0, 8049), '2:14:09')
    assert.equal(clockLeft(null, 0, 3 * 86400 + 5 * 3600 + 12 * 60), '3d 5h 12m')
    assert.equal(fmtDur(45 * 60_000), '45m')
    assert.equal(fmtDur(135 * 60_000), '2h15m')
  })

  test('burn rate and pace projection', () => {
    const now = 1_000_000_000
    const hist = [
      { t: now - 30 * 60_000, 'gemini-5h': 20 },
      { t: now - 5 * 60_000, 'gemini-5h': 45 },
    ]
    const perMs = burnPerMs(hist, 'gemini-5h', now, 3_600_000)
    assert.ok(perMs !== null)
    assert.ok(Math.abs(perMs * 60_000 - 1.0) < 1e-6)

    const p = pace(45, now + 120 * 60_000, perMs, now)
    assert.ok(p !== null)
    assert.ok(Math.abs(p.atReset - 165) < 1e-4)
    assert.ok(Math.abs(p.outInMs - 55 * 60_000) < 1)
  })

  test('renders payload and tracks model share across switches', () => {
    const td = fs.mkdtempSync(path.join(os.tmpdir(), 'bua-test-'))
    try {
      const sp = path.join(td, 'state.json')
      const p1 = {
        session_id: 's1',
        model: { id: 'gemini-4-hydrogen-low', display_name: 'Gemini 4 Hydrogen (Low)' },
        context_window: {
          total_input_tokens: 100_000,
          total_output_tokens: 10_000,
          context_window_size: 1_048_576,
          used_percentage: 62.0,
          current_usage: { input_tokens: 600_000, output_tokens: 50_000 },
        },
        quota: {
          'gemini-5h': { remaining_fraction: 0.69, reset_in_seconds: 8049 },
          'gemini-weekly': { remaining_fraction: 0.36, reset_in_seconds: 277_920 },
        },
      }
      const out1 = formatStatusline(p1, { statePath: sp, cols: 100, useColor: false, showFuse: false })
      assert.match(out1, /Context/)
      assert.match(out1, /\/compact/)
      assert.match(out1, /Session · 5h/)
      assert.match(out1, /31%/)
      assert.match(out1, /in 2:14:09/)
      assert.match(out1, /Weekly · 7d/)
      assert.match(out1, /64%/)
      assert.match(out1, /100%/)

      const p2 = {
        ...p1,
        model: { id: 'gemini-4-hydrogen-high', display_name: 'Gemini 4 Hydrogen (High)' },
        context_window: { ...p1.context_window, total_input_tokens: 200_000, total_output_tokens: 20_000 },
      }
      const out2 = formatStatusline(p2, { statePath: sp, cols: 100, useColor: false, showFuse: false })
      assert.match(out2, /100k in · 10k out/)
      assert.match(out2, /50%/)
    } finally {
      fs.rmSync(td, { recursive: true, force: true })
    }
  })

  test('weekly countdown is not truncated', () => {
    const td = fs.mkdtempSync(path.join(os.tmpdir(), 'bua-week-'))
    try {
      const payload = {
        session_id: 's-week',
        model: { id: 'gemini-4-hydrogen-high', display_name: 'Gemini 4 Hydrogen (High)' },
        context_window: { total_input_tokens: 50_000, total_output_tokens: 5_000, context_window_size: 1_048_576, used_percentage: 5.2 },
        quota: { 'gemini-weekly': { remaining_fraction: 0.88, reset_in_seconds: 4 * 86400 + 15 * 3600 + 6 * 60 } },
      }
      const out = formatStatusline(payload, { statePath: path.join(td, 's.json'), cols: 100, useColor: false, showFuse: false })
      assert.match(out, /in 4d 15h 06m/)
    } finally {
      fs.rmSync(td, { recursive: true, force: true })
    }
  })

  test('empty and malformed stdin never fail', () => {
    const script = path.join(ROOT, 'statusline.mjs')
    for (const bad of ['', 'not json', '[]', '{}']) {
      const res = spawnSync(process.execPath, [script, '--cols', '80'], { input: bad, encoding: 'utf8' })
      assert.equal(res.status, 0, res.stderr)
      assert.ok(res.stdout.trim().length > 0)
    }
  })

  test('stdin with a leading UTF-8 BOM is parsed, not dropped to empty payload', () => {
    // Real Windows writers (PowerShell pipelines, and agy.exe itself) commonly prepend
    // a UTF-8 BOM when writing text to a child's stdin. JSON.parse throws on a leading
    // BOM, so a naive parse silently falls back to {} and the status line gets stuck on
    // "no reading yet" / "no turns yet" forever, even though real data was sent.
    const script = path.join(ROOT, 'statusline.mjs')
    const payload = {
      session_id: 's-bom',
      model: { id: 'gemini-4-hydrogen-high', display_name: 'Gemini 4 Hydrogen (High)' },
      context_window: { total_input_tokens: 50_000, total_output_tokens: 5_000, context_window_size: 1_048_576, used_percentage: 19.9 },
    }
    const withBom = '﻿' + JSON.stringify(payload)
    const res = spawnSync(process.execPath, [script, '--cols', '100', '--no-color'], { input: withBom, encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /209k \/ 1M/)
    assert.match(res.stdout, /50k in . 5k out/)
    assert.doesNotMatch(res.stdout, /no reading yet/)
    assert.doesNotMatch(res.stdout, /no turns yet/)
  })

  test('installer preserves existing settings.json keys', () => {
    const td = fs.mkdtempSync(path.join(os.tmpdir(), 'bua-cfg-'))
    try {
      const cfgPath = path.join(td, 'settings.json')
      fs.writeFileSync(cfgPath, JSON.stringify({ model: 'Gemini 4 Hydrogen (High)', toolPermission: 'always-proceed' }))
      const script = path.join(ROOT, 'statusline.mjs')

      install(cfgPath, script)
      const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      assert.equal(saved.model, 'Gemini 4 Hydrogen (High)')
      assert.equal(saved.toolPermission, 'always-proceed')
      assert.equal(saved.statusLine.enabled, true)
      assert.equal(saved.statusLine.stack_with_default, true)

      assert.equal(uninstall(cfgPath), true)
      const after = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      assert.equal('statusLine' in after, false)
    } finally {
      fs.rmSync(td, { recursive: true, force: true })
    }
  })

  test('wide terminal expands fuse bar and aligns Deck rows right', () => {
    const td = fs.mkdtempSync(path.join(os.tmpdir(), 'bua-wide-'))
    try {
      const payload = {
        session_id: 's-wide',
        model: { id: 'gemini-4-hydrogen-high', display_name: 'Gemini 4 Hydrogen (High)' },
        context_window: { total_input_tokens: 50_000, total_output_tokens: 5_000, context_window_size: 1_048_576, used_percentage: 41.0 },
        quota: { 'gemini-5h': { remaining_fraction: 0.21, reset_in_seconds: 12_501 } },
      }
      const out = formatStatusline(payload, { statePath: path.join(td, 's.json'), cols: 200, useColor: false, showFuse: true })
      const lines = out.split('\n')
      assert.equal(lines.length, 3)
      assert.ok(lines[2].startsWith('USAGE '))
      for (const line of lines) {
        assert.ok(line.length >= 190 && line.length <= 200, `unexpected width ${line.length}`)
      }
    } finally {
      fs.rmSync(td, { recursive: true, force: true })
    }
  })

  test('installed command runs cleanly via cmd /c without quotes on Windows', () => {
    const cmd = formatCommand(process.execPath, path.join(ROOT, 'statusline.mjs'))
    if (process.platform === 'win32') {
      assert.ok(!cmd.includes('"'), `expected quote-free Windows command, got: ${cmd}`)
      const res = spawnSync('cmd', ['/c', cmd], { input: '{}', encoding: 'utf8' })
      assert.equal(res.status, 0, res.stderr)
      assert.match(res.stdout, /Context/)
    }
  })
})
