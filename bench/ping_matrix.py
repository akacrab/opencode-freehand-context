#!/usr/bin/env python3
"""Ping-level payload matrix: tools toggle x effort (structural prefix only).

Runs `opencode run` ping in the clean profile (plugin symlink => live code)
with FREEHAND_TOOLS=shell|all for a Muse model at two efforts, parses the
step_finish token counts from the JSON event stream, prints first-turn and
total full-input tokens. This measures the *prefix* effect at other efforts;
it says nothing about coding-task quality at those efforts (see BENCHMARKS §7/§9).
"""
import json, os, subprocess, sys, tempfile

PROFILE = os.path.expanduser("~/.config/opencode-freehand")
MODEL = "opencode-go/muse-ember-1.1"

def run_one(tools, effort):
    env = dict(os.environ)
    env.update({
        "OPENCODE_CONFIG_DIR": PROFILE,
        "OPENCODE_TEST_HOME": tempfile.mkdtemp(prefix="fh-ping-"),
        "OPENCODE_DISABLE_PROJECT_CONFIG": "1",
        "OPENCODE_CONFIG_PROJECT_DISABLE": "1",
        "OPENCODE_DISABLE_CLAUDE_CODE": "1",
        "OPENCODE_DISABLE_AUTOUPDATE": "1",
        "FREEHAND_TOOLS": tools,
    })
    for k in ("OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT"):
        env.pop(k, None)
    cmd = ["opencode", "run", "--standalone", "--auto", "--agent", "freehand",
           "-m", f"{MODEL}#{effort}", "--format", "json", "Reply with exactly: OK"]
    out = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=300, cwd=tempfile.mkdtemp(prefix="fh-ping-wd-"))
    first = total = calls = 0
    for line in out.stdout.splitlines():
        try: ev = json.loads(line)
        except Exception: continue
        part = ev.get("part") or {}
        if ev.get("type") == "step_finish" or part.get("type") == "step-finish":
            t = part.get("tokens") or {}
            full = (t.get("input", 0) + (t.get("cache") or {}).get("read", 0) + (t.get("cache") or {}).get("write", 0))
            if calls == 0: first = full
            total += full; calls += 1
    return {"tools": tools, "effort": effort, "calls": calls, "first_full_input": first, "total_full_input": total,
            "rc": out.returncode, "stderr_tail": out.stderr.strip().splitlines()[-1:] }

if __name__ == "__main__":
    results = []
    for effort in ("low", "max"):
        for tools in ("shell", "all"):
            r = run_one(tools, effort)
            results.append(r)
            print(json.dumps(r))
    print("SUMMARY " + json.dumps(results))
