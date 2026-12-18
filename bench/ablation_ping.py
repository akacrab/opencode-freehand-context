#!/usr/bin/env python3
"""Ablation pilot (#30): plugin ON (enforce) vs OFF (mode.json) ping prefix.

Same empty-config profile, same model/effort, only the plugin mode file
toggles. Isolates the plugin's total payload contribution (prompt rewrite,
strip, tool whitelist, notes) at ping level. Does NOT separate prompt vs
meter vs strip individually — that needs per-feature toggles per arm.
Restores mode.json (deletes it => enforce default) in a finally block.
"""
import json, os, subprocess, tempfile, pathlib, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ping_matrix as pm

MODE = pathlib.Path.home() / ".local/share/opencode/freehand/mode.json"
BASE = pathlib.Path(tempfile.gettempdir()) / "fh-ablation-profile"
(BASE / "plugins").mkdir(parents=True, exist_ok=True)
link = BASE / "plugins/freehand-context"
if not os.path.lexists(link):
    os.symlink(os.path.abspath("plugins/freehand-context"), link)
(BASE / "opencode.json").write_text('{"$schema":"https://opencode.ai/config.json"}\n')
pm.PROFILE = str(BASE)

def main():
    results = []
    try:
        MODE.write_text('{"mode":"off"}\n')
        results.append({"arm": "plugin-off", **pm.run_one("shell", "low")})
        MODE.unlink(missing_ok=True)
        results.append({"arm": "plugin-enforce", **pm.run_one("shell", "low")})
    finally:
        MODE.unlink(missing_ok=True)
    for r in results: print(json.dumps(r))
    print("SUMMARY " + json.dumps(results))

if __name__ == "__main__":
    main()
