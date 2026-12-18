#!/usr/bin/env python3
"""Harder-task pilot harness (#29): multi-file exact-spec bugfix, hidden tests.

Starter code spans two files (pricing.py + report.py) with a coupled bug
(tax-before-discount, truncation instead of half-up). The prompt spec is
exact but the work is multi-file with a regression surface (report rendering
must keep working) — harder than the one-shot §2 tasks, still not ambiguous.
Protocol: N trials per arm (default 2 for the pilot; 3+ for a real sweep),
fresh workdir per run, hidden pytest copied in only after the agent exits,
graded with `uv run --with pytest`. Arms use the same clean profiles as
bench.py (freehand plugin profile vs yolo-clean profile).
This pilot does NOT support quality claims beyond "both arms pass/fail this
task in these trials" — see BENCHMARKS.md §9.
"""
import json, os, pathlib, shutil, subprocess, tempfile, sys

PROFILES = {
    "freehand": (pathlib.Path.home() / ".config/opencode-freehand", "freehand"),
    "yolo": (pathlib.Path.home() / ".config/opencode-yolo-clean", "yolo"),
}
MODEL = "opencode-go/deepseek-v4.1-flash"

STARTER = {
"pricing.py": '''def total_cents(items, discount_pct=0, tax_pct=0):
    subtotal = sum(i["price_cents"] * i["qty"] for i in items)
    # BUG: tax computed on the undiscounted subtotal, discount after tax,
    # and int() truncation instead of half-up rounding.
    tax = int(subtotal * tax_pct / 100)
    discount = int(subtotal * discount_pct / 100)
    return subtotal + tax - discount

def fmt(cents):
    return f"${cents // 100}.{cents % 100:02d}"
''',
"report.py": '''from pricing import total_cents, fmt

def render(items, discount_pct=0, tax_pct=0):
    lines = []
    for i in items:
        lines.append(f"{i['name']} x{i['qty']}: {fmt(i['price_cents'] * i['qty'])}")
    lines.append(f"TOTAL: {fmt(total_cents(items, discount_pct, tax_pct))}")
    return "\\n".join(lines)
''',
}
HIDDEN = '''from pricing import total_cents, fmt
from report import render

ITEMS = [{"name": "pen", "price_cents": 333, "qty": 3}, {"name": "pad", "price_cents": 1050, "qty": 1}]

def test_discount_before_tax_half_up():
    # subtotal 2049; discount 10% = 204.9 -> 205; taxable 1844; tax 8% = 147.52 -> 148; total 1992
    assert total_cents(ITEMS, discount_pct=10, tax_pct=8) == 1992

def test_no_discount_no_tax():
    assert total_cents(ITEMS) == 2049

def test_half_up_not_bankers_or_truncation():
    # 1 item 5 cents, tax 50% -> 2.5 -> half-up 3 (bankers would give 2, trunc 2)
    assert total_cents([{"name": "x", "price_cents": 5, "qty": 1}], tax_pct=50) == 8

def test_report_total_and_lines():
    out = render(ITEMS, discount_pct=10, tax_pct=8)
    assert out.startswith("pen x3: $9.99")
    assert "pad x1: $10.50" in out
    assert out.endswith("TOTAL: $19.92")
'''
PROMPT = """Fix the pricing bug in this two-file Python project (pricing.py, report.py).

Spec: subtotal = sum(price_cents * qty). Discount is applied FIRST:
discount_cents = round-half-up(subtotal * discount_pct / 100). Tax is then
computed on the discounted amount: tax_cents = round-half-up((subtotal -
discount_cents) * tax_pct / 100), also half-up (not truncation, not banker's
rounding). total = subtotal - discount_cents + tax_cents.
report.render must keep its current line format and end with the TOTAL line
using the corrected total. Edit the code, then verify with a quick python run
of your own before finishing."""

def run_one(arm, trial):
    profile, agent = PROFILES[arm]
    work = pathlib.Path(tempfile.mkdtemp(prefix=f"fh-harder-{arm}-"))
    for name, text in STARTER.items():
        (work / name).write_text(text)
    env = dict(os.environ)
    env.update({"OPENCODE_CONFIG_DIR": str(profile), "OPENCODE_TEST_HOME": tempfile.mkdtemp(prefix="fh-harder-home-"),
                "OPENCODE_DISABLE_PROJECT_CONFIG": "1", "OPENCODE_CONFIG_PROJECT_DISABLE": "1",
                "OPENCODE_DISABLE_CLAUDE_CODE": "1", "OPENCODE_DISABLE_AUTOUPDATE": "1"})
    for k in ("OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "FREEHAND_TOOLS"):
        env.pop(k, None)
    cmd = ["opencode", "run", "--standalone", "--auto", "--agent", agent, "-m", MODEL, "--format", "json", PROMPT]
    out = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=600, cwd=str(work))
    (work / "test_hidden.py").write_text(HIDDEN)
    grade = subprocess.run(["uv", "run", "--with", "pytest", "pytest", "-q", "test_hidden.py"],
                           capture_output=True, text=True, timeout=300, cwd=str(work))
    passed = grade.returncode == 0
    # token totals from step_finish events
    total_in = calls = 0
    for line in out.stdout.splitlines():
        try: ev = json.loads(line)
        except Exception: continue
        part = ev.get("part") or {}
        if ev.get("type") == "step_finish" or part.get("type") == "step-finish":
            t = part.get("tokens") or {}
            total_in += t.get("input", 0) + (t.get("cache") or {}).get("read", 0) + (t.get("cache") or {}).get("write", 0)
            calls += 1
    return {"arm": arm, "trial": trial, "pass": passed, "calls": calls, "total_full_input": total_in,
            "workdir": str(work), "grade_tail": grade.stdout.strip().splitlines()[-1:]}

if __name__ == "__main__":
    trials = int(sys.argv[1]) if len(sys.argv) > 1 else 2
    results = []
    for arm in ("freehand", "yolo"):
        for t in range(1, trials + 1):
            r = run_one(arm, t)
            results.append(r); print(json.dumps(r), flush=True)
    print("SUMMARY " + json.dumps(results))
