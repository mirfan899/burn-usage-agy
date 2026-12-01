"""Install or uninstall the burn-usage-agy statusLine in Antigravity CLI (`agy`).

Updates ~/.gemini/antigravity-cli/settings.json non-destructively, preserving
all existing model, permission, and workspace settings.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def default_settings_path() -> Path:
    return Path.home() / ".gemini" / "antigravity-cli" / "settings.json"


def install(settings_path: Path, script_path: Path, replace_default: bool = False) -> dict:
    data: dict = {}
    if settings_path.exists():
        data = json.loads(settings_path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError(f"{settings_path} must contain a JSON object")

    exe = sys.executable or "python"
    # On Windows, cmd /c strips outer quotes when the command begins with '"', breaking paths with spaces.
    prefix = "call " if sys.platform == "win32" else ""
    cmd = f'{prefix}"{exe}" "{script_path.resolve()}"'
    data["statusLine"] = {
        "type": "command",
        "command": cmd,
        "padding": 0,
        "enabled": True,
        "stack_with_default": not replace_default,
    }
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    settings_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    return data


def uninstall(settings_path: Path) -> bool:
    if not settings_path.exists():
        return False
    data = json.loads(settings_path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and "statusLine" in data:
        del data["statusLine"]
        settings_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        return True
    return False


def main() -> int:
    ap = argparse.ArgumentParser(description="Configure burn-usage-agy as your Antigravity CLI (`agy`) statusLine.")
    ap.add_argument("--settings", type=Path, default=default_settings_path(), help="Path to agy settings.json.")
    ap.add_argument("--replace-default", action="store_true", help="Hide agy's built-in statusLine instead of stacking below it.")
    ap.add_argument("--uninstall", action="store_true", help="Remove statusLine from settings.json.")
    args = ap.parse_args()

    script_path = Path(__file__).resolve().parent / "statusline.py"
    if args.uninstall:
        removed = uninstall(args.settings)
        print(f"Removed statusLine from {args.settings}" if removed else f"No statusLine entry in {args.settings}")
        return 0

    cfg = install(args.settings, script_path, replace_default=args.replace_default)
    print(f"Installed burn-usage-agy statusLine into {args.settings}:")
    print(json.dumps(cfg["statusLine"], indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
