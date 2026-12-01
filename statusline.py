"""Deck-style burn-usage status line for Antigravity CLI (`agy`).

Reads the `agy` statusLine JSON payload from stdin and prints a compact,
ANSI-styled Deck usage meter: Context, Quota windows (with burn pace and
reset countdown), and current model token share, plus an optional left fuse bar.

Zero external dependencies (Python 3.10+ stdlib only) and fail-safe on
malformed/incomplete payloads so it never trips `agy`'s statusLine circuit
breaker.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


# --- Deck palette (matching burn-usage/hooks/register.tsx) ------------------
OK = ((93, 202, 165), (4, 52, 44))       # #5DCAA5 on #04342C
WARN = ((235, 168, 58), (65, 36, 2))     # #EBA83A on #412402
HOT = ((226, 112, 111), (80, 19, 19))    # #E2706F on #501313
PURPLE = ((156, 149, 236), (38, 33, 92)) # #9C95EC on #26215C
OTHER = ((119, 117, 111), (242, 240, 234))

TIER_COLORS = {
    "haiku": OK,
    "low": OK,
    "flash": OK,
    "sonnet": PURPLE,
    "medium": PURPLE,
    "hydrogen": PURPLE,
    "argon": PURPLE,
    "opus": WARN,
    "high": WARN,
    "xhigh": WARN,
    "max": WARN,
    "pro": WARN,
    "ultra": WARN,
    "other": OTHER,
}

TRACK_BG = (43, 42, 40)   # #2b2a28
MUTED = (154, 152, 147)   # #9a9893
TEXT = (232, 230, 225)    # #e8e6e1
GOLD = (194, 168, 126)    # #c2a87e
ORANGE = (232, 131, 58)   # #e8833a
RED = (229, 72, 77)       # #e5484d
YELLOW = (255, 209, 102)  # #ffd166
WHITE = (255, 244, 224)   # #fff4e0

LABEL_W = 14
RIGHT_W = 14
EIGHTHS = " ▁▂▃▄▅▆▇█"
RESET = "\x1b[0m"


def _fg(rgb: tuple[int, int, int]) -> str:
    return f"\x1b[38;2;{rgb[0]};{rgb[1]};{rgb[2]}m"


def _bg(rgb: tuple[int, int, int]) -> str:
    return f"\x1b[48;2;{rgb[0]};{rgb[1]};{rgb[2]}m"


# --- Formatting & Deck math (ported from hooks/burn.ts) ---------------------
def phase(p: float) -> str:
    """Circle glyph that fills with percentage: ○ ◔ ◑ ◕ ●."""
    idx = min(4, max(0, math.floor((p + 12.5) / 25.0)))
    return "○◔◑◕●"[idx]


def fmt_k(n: float) -> str:
    """124k, 1M, 1.5M: compact tokens without trailing .0."""
    n = max(0, float(n))
    if n >= 1_000_000:
        val = f"{n / 1_000_000:.1f}"
        if val.endswith(".0"):
            val = val[:-2]
        return f"{val}M"
    if n >= 1000:
        return f"{round(n / 1000)}k"
    return str(int(round(n)))


def token_count(n: float) -> str:
    """842, 84k, 1.2M."""
    n = max(0, float(n))
    if n < 1000:
        return str(int(round(n)))
    if n < 1e6:
        return f"{round(n / 1000)}k"
    return f"{n / 1e6:.1f}M"


def fmt_dur(ms: float) -> str:
    """45m, 2h15m, 3d 5h: span for 'out in ~...'."""
    m = max(1, round(ms / 60_000))
    if m >= 48 * 60:
        hr = round((m % 1440) / 60)
        return f"{m // 1440}d{f' {hr}h' if hr else ''}"
    return f"{m}m" if m < 60 else f"{m // 60}h{f'{m % 60}m' if m % 60 else ''}"


def parse_iso_ms(iso: str) -> float | None:
    if not iso:
        return None
    try:
        s = iso.strip()
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp() * 1000.0
    except Exception:
        return None


def clock_left(reset_ms: float | None, now_ms: float, reset_in_seconds: float | None = None) -> str:
    """2:14:09, or 3d 5h 12m when >= 1 day out."""
    if reset_in_seconds is not None and math.isfinite(reset_in_seconds):
        sec = max(0, int(reset_in_seconds))
    elif reset_ms is not None and math.isfinite(reset_ms):
        sec = max(0, int((reset_ms - now_ms) // 1000))
    else:
        return ""
    d = sec // 86400
    hr = (sec % 86400) // 3600
    m = (sec % 3600) // 60
    s = sec % 60
    if d > 0:
        return f"{d}d {hr}h {m:02d}m"
    return f"{hr}:{m:02d}:{s:02d}"


def burn_per_ms(history: list[dict[str, float]], key: str, now_ms: float, span_ms: float) -> float | None:
    recent = [x for x in history if now_ms - x.get("t", 0) <= span_ms and key in x and x[key] >= 0]
    if len(recent) < 2:
        return None
    a, b = recent[0], recent[-1]
    gap = b["t"] - a["t"]
    if gap < 5 * 60_000 or b[key] < a[key]:
        return None
    return (b[key] - a[key]) / gap


def compute_pace(percent: float, reset_ms: float | None, per_ms: float | None, now_ms: float) -> dict[str, float | None] | None:
    if not per_ms or reset_ms is None:
        return None
    left = reset_ms - now_ms
    if left <= 0:
        return None
    at_reset = min(999.0, percent + per_ms * left)
    out_in_ms = max(0.0, (100.0 - percent) / per_ms) if at_reset > 100.0 else None
    return {"at_reset": at_reset, "out_in_ms": out_in_ms}


def model_family(model_id: str) -> str:
    low = model_id.lower()
    for k in ("opus", "sonnet", "haiku", "xhigh", "high", "medium", "low", "flash", "hydrogen", "argon", "pro", "ultra"):
        if k in low:
            return k
    return "other"


def format_model_name(model_obj: Any) -> str:
    if isinstance(model_obj, dict):
        name = str(model_obj.get("display_name") or model_obj.get("id") or "Model")
    else:
        name = str(model_obj or "Model")
    # Compact long names like "Gemini 4 Hydrogen (High)" -> "Gemini 4H (Hi)" if > LABEL_W
    if len(name) <= LABEL_W:
        return name
    short = re.sub(r"^Gemini\s+", "Gem ", name, flags=re.I)
    short = short.replace("Hydrogen", "H").replace("Argon", "Ar").replace("Carbon", "C")
    short = short.replace("(Medium)", "(Med)").replace("(XHigh)", "(XH)").replace("(High)", "(Hi)").replace("(Low)", "(Lo)")
    return short[:LABEL_W]


def format_quota_label(bucket: str, reset_ms: float | None, now_ms: float, reset_in_sec: float | None) -> tuple[str, str, float]:
    """Returns (label, tag, span_ms_for_pace)."""
    b = bucket.lower()
    left_sec = reset_in_sec
    if left_sec is None and reset_ms is not None:
        left_sec = max(0.0, (reset_ms - now_ms) / 1000.0)
    is_weekly = "week" in b or "7d" in b or (left_sec is not None and left_sec > 12 * 3600)
    is_5h = "5h" in b or "session" in b or "five" in b

    if is_5h:
        return "Session · 5h", "5h", 3_600_000.0
    if is_weekly:
        prefix = re.sub(r"[-_]*(weekly|7d)$", "", bucket, flags=re.I).strip("-_ ")
        if not prefix or prefix.lower() == "gemini":
            return "Weekly · 7d", "7d", 24 * 3_600_000.0
        tag = prefix[:6].capitalize()
        return f"Weekly · {tag}"[:LABEL_W], tag, 24 * 3_600_000.0
    clean = bucket.replace("_", " ").replace("-", " ").strip().title()
    return clean[:LABEL_W], clean[:6], 3_600_000.0


# --- Persistent history for pace & per-model session share ------------------
def default_state_path() -> Path:
    env = os.environ.get("BURN_USAGE_STATE_FILE")
    if env:
        return Path(env)
    return Path.home() / ".gemini" / "antigravity-cli" / "burn-usage-state.json"


def load_state(path: Path) -> dict[str, Any]:
    try:
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def save_state(path: Path, state: dict[str, Any]) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


def update_model_tally(
    state: dict[str, Any],
    session_id: str,
    model_key: str,
    total_in: int,
    total_out: int,
) -> tuple[int, int, float]:
    """Tracks per-model token usage within a session so switching models reports accurate share."""
    sess = state.setdefault("session", {})
    if sess.get("id") != session_id:
        sess = {"id": session_id, "last_in": 0, "last_out": 0, "models": {}}
        state["session"] = sess

    d_in = total_in - int(sess.get("last_in", 0))
    d_out = total_out - int(sess.get("last_out", 0))
    if d_in < 0 or d_out < 0:
        d_in, d_out = total_in, total_out
    sess["last_in"] = total_in
    sess["last_out"] = total_out

    models = sess.setdefault("models", {})
    cur = models.setdefault(model_key, {"in": 0, "out": 0})
    if d_in > 0 or d_out > 0:
        cur["in"] = int(cur.get("in", 0)) + d_in
        cur["out"] = int(cur.get("out", 0)) + d_out
    elif total_in + total_out > 0 and sum(int(m.get("in", 0)) + int(m.get("out", 0)) for m in models.values()) == 0:
        cur["in"] = total_in
        cur["out"] = total_out

    all_tot = sum(int(m.get("in", 0)) + int(m.get("out", 0)) for m in models.values())
    cur_in = int(cur.get("in", 0))
    cur_out = int(cur.get("out", 0))
    share = (cur_in + cur_out) / all_tot if all_tot > 0 else 0.0
    return cur_in, cur_out, share


# --- Rendering --------------------------------------------------------------
def _mix(a: tuple[int, int, int], b: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        round(a[0] * (1 - t) + b[0] * t),
        round(a[1] * (1 - t) + b[1] * t),
        round(a[2] * (1 - t) + b[2] * t),
    )


def render_fuse_lines(bar_w: int, fraction: float, now_s: float, use_color: bool) -> list[str]:
    """3-row unicode fire bar on the left, matching burn-usage's fuse aesthetic."""
    filled = max(1, min(bar_w, round(fraction * bar_w)))
    heat = max(0.0, min(1.0, fraction))
    label_color = RED if heat > 0.75 else ORANGE if heat > 0.45 else GOLD
    rows: list[str] = []

    # Top flame row + middle flame row + bottom bar row
    for y in range(3):
        parts: list[str] = []
        if y == 0:
            left = "USAGE ".ljust(6)
        elif y == 1:
            left = "      "
        else:
            left = "      "
        if use_color and y == 0:
            parts.append(f"\x1b[1m{_fg(label_color)}{left}{RESET}")
        else:
            parts.append(left)

        for x in range(bar_w):
            if y == 2:
                if x < filled:
                    along = 1.0 if filled <= 1 else x / (filled - 1)
                    fg_c = WHITE if x == filled - 1 else _mix(GOLD, _mix(ORANGE, RED, max(0.0, (heat - 0.5) * 2)), along)
                    parts.append(f"{_fg(fg_c)}█{RESET}" if use_color else "█")
                else:
                    parts.append(f"{_fg((60, 56, 52))}░{RESET}" if use_color else "░")
            else:
                if x >= filled:
                    parts.append(" ")
                    continue
                lead = 1.0 - min(1.0, (filled - 1 - x) / max(4.0, filled * 0.6))
                wob = 0.5 + 0.25 * math.sin(now_s * 9.1 + x * 1.7) + 0.25 * math.sin(now_s * 5.3 - x * 2.9)
                h_px = 16.0 * min(1.0, (0.35 + 0.4 * heat + 0.45 * lead) * (0.35 + 0.9 * wob))
                from_bottom = 1 - y
                eighths = max(0, min(8, round(h_px - from_bottom * 8)))
                if eighths > 0:
                    ch = EIGHTHS[eighths]
                    c = _mix(YELLOW, ORANGE, 0.5 if y == 1 else 0.9) if y == 1 else _mix(ORANGE, RED, 0.5)
                    parts.append(f"{_fg(c)}{ch}{RESET}" if use_color else ch)
                else:
                    parts.append(" ")
        rows.append("".join(parts))
    return rows


def render_row(
    glyph: str,
    glyph_color: tuple[int, int, int],
    label: str,
    text: str,
    pct_val: float,
    colors: tuple[tuple[int, int, int], tuple[int, int, int]],
    right: str,
    bar_w: int,
    use_color: bool,
) -> str:
    fill_rgb, on_rgb = colors
    inner = (" " + text + " ")[:bar_w].ljust(bar_w)
    f = max(0, min(bar_w, round((bar_w * max(0.0, pct_val)) / 100.0)))
    lbl = label[:LABEL_W].ljust(LABEL_W)
    rgt = right[:RIGHT_W].rjust(RIGHT_W)

    if not use_color:
        return f"{glyph} {lbl} [{inner}] {rgt}".rstrip()

    bar_filled = f"\x1b[1m{_fg(on_rgb)}{_bg(fill_rgb)}{inner[:f]}{RESET}" if f > 0 else ""
    bar_empty = f"{_fg(MUTED)}{_bg(TRACK_BG)}{inner[f:]}{RESET}" if f < bar_w else ""
    return f"{_fg(glyph_color)}{glyph}{RESET} {_fg(TEXT)}{lbl}{RESET} {bar_filled}{bar_empty} {_fg(MUTED)}{rgt}{RESET}"


def format_statusline(payload: dict[str, Any], state_path: Path | None = None, cols: int | None = None, use_color: bool = True, show_fuse: bool = True) -> str:
    now_ms = time.time() * 1000.0
    if cols is None:
        cols = max(50, shutil.get_terminal_size((100, 24)).columns)
    bar_w = max(24, min(42, int((cols - 20) * 0.36)))

    sp = state_path or default_state_path()
    state = load_state(sp)
    history: list[dict[str, float]] = [x for x in state.get("history", []) if isinstance(x, dict) and now_ms - x.get("t", 0) <= 24 * 3_600_000]

    deck_rows: list[str] = []

    # 1. Context row
    cw = payload.get("context_window") or {}
    ctx_pct = cw.get("used_percentage")
    ctx_size = int(cw.get("context_window_size") or 0)
    cur_usage = cw.get("current_usage") or {}
    cur_tokens = (
        int(cur_usage.get("input_tokens") or 0)
        + int(cur_usage.get("output_tokens") or 0)
        + int(cur_usage.get("cache_read_input_tokens") or 0)
        + int(cur_usage.get("cache_creation_input_tokens") or 0)
    )
    if cur_tokens <= 0 and ctx_pct is not None and ctx_size > 0:
        cur_tokens = round(float(ctx_pct) * ctx_size / 100.0)
    if ctx_pct is None and ctx_size > 0 and cur_tokens > 0:
        ctx_pct = 100.0 * cur_tokens / ctx_size

    if ctx_pct is None or ctx_size <= 0:
        deck_rows.append(render_row("●", MUTED, "Context", "no reading yet", 0.0, PURPLE, "", bar_w, use_color))
        ctx_heat = 0.0
    else:
        p = max(0.0, min(100.0, float(ctx_pct)))
        c = HOT if p >= 85 else WARN if p >= 60 else PURPLE
        g = "!" if p >= 85 else phase(p)
        txt = f"{fmt_k(cur_tokens)} / {fmt_k(ctx_size)}{' · /compact' if p >= 60 else ''}"
        deck_rows.append(render_row(g, c[0], "Context", txt, p, c, f"{round(p)}%", bar_w, use_color))
        ctx_heat = p / 100.0

    # 2. Quota rows
    quota = payload.get("quota") or {}
    hist_entry: dict[str, float] = {"t": now_ms}
    max_quota_heat = 0.0
    if isinstance(quota, dict) and quota:
        # Sort shorter windows before weekly windows
        def sort_key(kv: tuple[str, Any]) -> tuple[int, str]:
            k, v = kv
            sec = v.get("reset_in_seconds") if isinstance(v, dict) else None
            return (0 if ("5h" in k.lower() or "session" in k.lower() or (sec is not None and sec <= 12 * 3600)) else 1, k)

        for bucket, info in sorted(quota.items(), key=sort_key):
            if not isinstance(info, dict) or info.get("remaining_fraction") is None:
                continue
            rem = max(0.0, min(1.0, float(info["remaining_fraction"])))
            used_pct = (1.0 - rem) * 100.0
            max_quota_heat = max(max_quota_heat, used_pct / 100.0)
            hist_entry[bucket] = used_pct

            reset_iso = str(info.get("reset_time") or "")
            reset_in_sec = info.get("reset_in_seconds")
            reset_ms = parse_iso_ms(reset_iso)
            if reset_ms is None and reset_in_sec is not None:
                reset_ms = now_ms + float(reset_in_sec) * 1000.0

            label, tag, span_ms = format_quota_label(bucket, reset_ms, now_ms, float(reset_in_sec) if reset_in_sec is not None else None)
            per_ms = burn_per_ms(history, bucket, now_ms, span_ms)
            at = compute_pace(used_pct, reset_ms, per_ms, now_ms)
            out_txt = f"out in ~{fmt_dur(at['out_in_ms'])}" if at and at["out_in_ms"] is not None else ""
            reset_txt = f"~{round(at['at_reset'])}% at reset" if at and not out_txt and at["at_reset"] is not None and at["at_reset"] >= used_pct + 1 else ""
            state_lvl = "hot" if used_pct >= 80 else "warn" if (used_pct >= 50 or (out_txt and used_pct >= 40)) else "ok"
            c = HOT if state_lvl == "hot" else WARN if state_lvl == "warn" else OK
            glyph = "!" if state_lvl == "hot" else "◑" if state_lvl == "warn" else "◔"
            tail = out_txt or reset_txt or "used"
            bar_txt = f"{tag} · {round(used_pct)}% · {tail}"
            left_str = clock_left(reset_ms, now_ms, float(reset_in_sec) if reset_in_sec is not None else None)
            deck_rows.append(render_row(glyph, c[0], label, bar_txt, min(100.0, used_pct), c, f"in {left_str}" if left_str else "", bar_w, use_color))

    if len(hist_entry) > 1:
        if not history or now_ms - history[-1]["t"] >= 20_000 or any(abs(hist_entry.get(k, -1) - history[-1].get(k, -1)) >= 0.05 for k in hist_entry if k != "t"):
            history.append(hist_entry)
    state["history"] = history[-1000:]

    # 3. Current model row
    model_obj = payload.get("model")
    model_label = format_model_name(model_obj)
    model_id = str(model_obj.get("id") or model_obj.get("display_name") or model_label) if isinstance(model_obj, dict) else str(model_obj or "model")
    tot_in = int(cw.get("total_input_tokens") or 0)
    tot_out = int(cw.get("total_output_tokens") or 0)
    session_id = str(payload.get("session_id") or "default")
    m_in, m_out, share = update_model_tally(state, session_id, model_id, tot_in, tot_out)
    save_state(sp, state)

    fam = model_family(model_id)
    tier_c = TIER_COLORS.get(fam, OTHER)
    if m_in == 0 and m_out == 0:
        deck_rows.append(render_row("●", MUTED, model_label, "no turns yet", 0.0, tier_c, "", bar_w, use_color))
    else:
        share_pct = share * 100.0
        deck_rows.append(render_row(phase(share_pct), tier_c[0], model_label, f"{token_count(m_in)} in · {token_count(m_out)} out", share_pct, tier_c, f"{round(share_pct)}%", bar_w, use_color))

    # Optional left fuse bar if terminal is wide enough
    deck_w = 2 + LABEL_W + 1 + bar_w + 1 + RIGHT_W
    fuse_w = cols - deck_w - 10
    if show_fuse and fuse_w >= 10:
        fuse_w = min(28, fuse_w)
        heat = max(ctx_heat, max_quota_heat)
        fuse_lines = render_fuse_lines(fuse_w, max(0.05, heat), time.time(), use_color)
        # Pad fuse to match deck_rows height (bottom-aligned like Register.tsx alignItems="flex-end")
        pad_top = max(0, len(deck_rows) - len(fuse_lines))
        blank_fuse = " " * (6 + fuse_w)
        padded_fuse = [blank_fuse] * pad_top + fuse_lines
        out_lines = [f"{padded_fuse[i]}  {deck_rows[i]}" if i < len(padded_fuse) else f"{blank_fuse}  {deck_rows[i]}" for i in range(len(deck_rows))]
        return "\n".join(out_lines)

    return "\n".join(deck_rows)


def demo_payload() -> dict[str, Any]:
    return {
        "session_id": "demo-session",
        "model": {"id": "gemini-4-hydrogen-high", "display_name": "Gemini 4 Hydrogen (High)", "effort": "high"},
        "context_window": {
            "total_input_tokens": 184_200,
            "total_output_tokens": 24_600,
            "context_window_size": 1_048_576,
            "used_percentage": 19.9,
            "current_usage": {"input_tokens": 142_000, "output_tokens": 12_400, "cache_read_input_tokens": 54_000},
        },
        "quota": {
            "gemini-5h": {"remaining_fraction": 0.69, "reset_in_seconds": 8049},
            "gemini-weekly": {"remaining_fraction": 0.36, "reset_in_seconds": 277_920},
        },
    }


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    ap = argparse.ArgumentParser(description="Deck-style burn-usage status line for Antigravity CLI (agy).")
    ap.add_argument("--demo", action="store_true", help="Print a sample status line and exit.")
    ap.add_argument("--no-color", action="store_true", help="Disable ANSI colors.")
    ap.add_argument("--no-fuse", action="store_true", help="Omit the left fire bar.")
    ap.add_argument("--cols", type=int, default=None, help="Override terminal column width.")
    args = ap.parse_args()

    if args.demo:
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            print(format_statusline(demo_payload(), state_path=Path(td) / "demo.json", cols=args.cols or 100, use_color=not args.no_color, show_fuse=not args.no_fuse))
        return 0

    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
        if not isinstance(payload, dict):
            payload = {}
    except Exception:
        payload = {}

    try:
        print(format_statusline(payload, cols=args.cols, use_color=not args.no_color, show_fuse=not args.no_fuse))
    except Exception:
        # Never raise to avoid tripping agy's statusLine failure counter.
        print("burn-usage: waiting for session data")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
