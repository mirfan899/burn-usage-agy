# burn-usage-agy (Deck style)

Deck-style usage meter for **Google Antigravity CLI (`agy`)**, ported to zero-dependency Node.js (`node >= 18`) from [burn-usage](https://github.com/mirfan899/burn-usage) (no npm packages, no network calls).

```text
                                    ◔ Context         208k / 1M                                20%
USAGE ▁▁  ▃   ▆ ▁▂▇▁▂█▅▅            ◔ Session · 5h    5h · 31% · used                  in 2:14:09
      ██▇▅█▆█▆█▆████████            ◑ Weekly · 7d     7d · 64% · used                in 3d 5h 12m
      ██████████████████░░░░░░░░░░  ● Gem 4 H (Hi)    184k in · 25k out                       100%
```

- **Context:** current window usage, `○◔◑◕●` fill glyph (turns `!` at 85%), amber `/compact` prompt at 60%, red at 85%.
- **Quota buckets:** every bucket reported by `agy`'s `statusLine` payload (`5h`, `weekly`, etc.), with Deck burn-rate pace (`~52% at reset` / `out in ~1h20m`), countdown (`in 2:14:09` / `in 3d 5h 12m`), and amber/red thresholds at 50%/80%.
- **Current model:** tracks per-model token deltas across model switches within a session and displays the active model's token share (`in · out`).
- **Left fuse bar:** 3-row unicode fire bar that collapses automatically on narrow terminals (or with `--no-fuse`).

## Install

```bash
git clone https://github.com/mirfan899/burn-usage-agy
cd burn-usage-agy
node install.mjs
```

Options:
- `node statusline.mjs --demo` — preview the meter in your terminal.
- `node install.mjs --replace-default` — replace `agy`'s built-in status line instead of stacking below it.
- `node install.mjs --uninstall` — remove `statusLine` from `~/.gemini/antigravity-cli/settings.json`.
- `agy plugin install .` — also installs the bundled `burn` skill (`skills/burn/SKILL.md`).

## Tests

```bash
node --test
```

## Font

`◔` and `◑` are missing from some terminal fonts (e.g. Consolas). Use a font with full Unicode block/geometric coverage such as DejaVu Sans Mono or Cascadia Mono.

## Credits & Licences

- Ported from [mirfan899/burn-usage](https://github.com/mirfan899/burn-usage) (MIT, `LICENSE`), based on OneWave AI's `burn-meter` (MIT) and [nvr0x5/claude-deck](https://github.com/nvr0x5/claude-deck) (MIT, `DECK-LICENSE`).
