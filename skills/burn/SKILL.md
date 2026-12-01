---
name: burn
description: >-
  Manage, preview, or configure the Deck-style burn-usage-agy statusLine meter
  for Antigravity CLI (`agy`). Use when the user asks to enable, disable,
  preview (`--demo`), replace default status line, or troubleshoot `burn-usage-agy`.
---

# Burn Usage (`agy`)

`burn-usage-agy` renders a Deck-style usage meter on Antigravity CLI's `statusLine`
(Context fill, Quota windows with burn-pace & countdown, current model token share,
and a left fire bar) in zero-dependency Node.js (`node >= 18`).

## Actions

- **Preview demo:** Run `node "<plugin_root>/statusline.mjs" --demo`
- **Enable / update `statusLine`:** Run `node "<plugin_root>/install.mjs"`
- **Replace built-in `statusLine`:** Run `node "<plugin_root>/install.mjs" --replace-default`
- **Disable / remove `statusLine`:** Run `node "<plugin_root>/install.mjs" --uninstall`
- **Check live state:** Inspect `~/.gemini/antigravity-cli/settings.json` (`statusLine` block) and run `/statusline enable` in `agy` if paused.
