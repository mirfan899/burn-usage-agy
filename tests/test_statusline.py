"""Unit tests for burn-usage-agy statusLine and installer."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import install as agy_install  # noqa: E402
import statusline as sl  # noqa: E402


class TestBurnUsageAgy(unittest.TestCase):
    def test_phase_matches_burn_ts(self):
        self.assertEqual("".join(sl.phase(p) for p in (0, 10, 20, 50, 70, 90, 100)), "○○◔◑◕●●")

    def test_token_formatting(self):
        self.assertEqual(sl.fmt_k(842), "842")
        self.assertEqual(sl.fmt_k(124_000), "124k")
        self.assertEqual(sl.fmt_k(1_000_000), "1M")
        self.assertEqual(sl.fmt_k(1_500_000), "1.5M")
        self.assertEqual(sl.token_count(1_200_000), "1.2M")

    def test_clock_left_and_fmt_dur(self):
        self.assertEqual(sl.clock_left(None, 0, reset_in_seconds=8049), "2:14:09")
        self.assertEqual(sl.clock_left(None, 0, reset_in_seconds=3 * 86400 + 5 * 3600 + 12 * 60), "3d 5h 12m")
        self.assertEqual(sl.fmt_dur(45 * 60_000), "45m")
        self.assertEqual(sl.fmt_dur(135 * 60_000), "2h15m")

    def test_pace_and_burn_per_ms(self):
        now = 1_000_000_000.0
        hist = [
            {"t": now - 30 * 60_000, "gemini-5h": 20.0},
            {"t": now - 5 * 60_000, "gemini-5h": 45.0},
        ]
        per_ms = sl.burn_per_ms(hist, "gemini-5h", now, 3_600_000.0)
        self.assertIsNotNone(per_ms)
        self.assertAlmostEqual(per_ms * 60_000, 1.0, places=5)

        res = sl.compute_pace(45.0, now + 120 * 60_000, per_ms, now)
        self.assertIsNotNone(res)
        self.assertAlmostEqual(res["at_reset"], 165.0, places=3)
        self.assertAlmostEqual(res["out_in_ms"], 55 * 60_000, places=1)

    def test_render_full_payload_and_model_switching(self):
        with tempfile.TemporaryDirectory() as td:
            sp = Path(td) / "state.json"
            p1 = {
                "session_id": "s1",
                "model": {"id": "gemini-4-hydrogen-low", "display_name": "Gemini 4 Hydrogen (Low)"},
                "context_window": {
                    "total_input_tokens": 100_000,
                    "total_output_tokens": 10_000,
                    "context_window_size": 1_048_576,
                    "used_percentage": 62.0,
                    "current_usage": {"input_tokens": 600_000, "output_tokens": 50_000},
                },
                "quota": {
                    "gemini-5h": {"remaining_fraction": 0.69, "reset_in_seconds": 8049},
                    "gemini-weekly": {"remaining_fraction": 0.36, "reset_in_seconds": 277_920},
                },
            }
            out1 = sl.format_statusline(p1, state_path=sp, cols=100, use_color=False, show_fuse=False)
            self.assertIn("Context", out1)
            self.assertIn("/compact", out1)
            self.assertIn("Session · 5h", out1)
            self.assertIn("31%", out1)
            self.assertIn("in 2:14:09", out1)
            self.assertIn("Weekly · 7d", out1)
            self.assertIn("64%", out1)
            self.assertIn("100%", out1)

            p2 = dict(p1)
            p2["model"] = {"id": "gemini-4-hydrogen-high", "display_name": "Gemini 4 Hydrogen (High)"}
            p2["context_window"] = dict(p1["context_window"], total_input_tokens=200_000, total_output_tokens=20_000)
            out2 = sl.format_statusline(p2, state_path=sp, cols=100, use_color=False, show_fuse=False)
            self.assertIn("100k in · 10k out", out2)
            self.assertIn("50%", out2)

    def test_weekly_countdown_not_truncated(self):
        with tempfile.TemporaryDirectory() as td:
            sp = Path(td) / "state.json"
            payload = {
                "session_id": "s-week",
                "model": {"id": "gemini-4-hydrogen-high", "display_name": "Gemini 4 Hydrogen (High)"},
                "context_window": {"total_input_tokens": 50_000, "total_output_tokens": 5_000, "context_window_size": 1_048_576, "used_percentage": 5.2},
                "quota": {"gemini-weekly": {"remaining_fraction": 0.88, "reset_in_seconds": 4 * 86400 + 15 * 3600 + 6 * 60}},
            }
            out = sl.format_statusline(payload, state_path=sp, cols=100, use_color=False, show_fuse=False)
            self.assertIn("in 4d 15h 06m", out)

    def test_empty_and_malformed_stdin_never_fail(self):
        script = ROOT / "statusline.py"
        for bad_input in ("", "not json", "[]", "{}"):
            proc = subprocess.run([sys.executable, str(script), "--cols", "80"], input=bad_input, text=True, capture_output=True)
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            self.assertTrue(proc.stdout.strip())

    def test_installer_preserves_existing_settings(self):
        with tempfile.TemporaryDirectory() as td:
            cfg_path = Path(td) / "settings.json"
            cfg_path.write_text(json.dumps({"model": "Gemini 4 Hydrogen (High)", "toolPermission": "always-proceed"}), encoding="utf-8")
            script = ROOT / "statusline.py"

            agy_install.install(cfg_path, script, replace_default=False)
            saved = json.loads(cfg_path.read_text(encoding="utf-8"))
            self.assertEqual(saved["model"], "Gemini 4 Hydrogen (High)")
            self.assertEqual(saved["toolPermission"], "always-proceed")
            self.assertTrue(saved["statusLine"]["enabled"])
            self.assertTrue(saved["statusLine"]["stack_with_default"])

            self.assertTrue(agy_install.uninstall(cfg_path))
            after = json.loads(cfg_path.read_text(encoding="utf-8"))
            self.assertNotIn("statusLine", after)


if __name__ == "__main__":
    unittest.main()
