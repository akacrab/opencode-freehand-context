import json, os, shutil, subprocess, sys, tempfile, time, pathlib

ROOT = pathlib.Path.home() / ".local/share/opencode/freehand/bench-max-1"
WORK = ROOT / "runs"
RESULTS = ROOT / "results.jsonl"
MODEL = "opencode-go/muse-ember-1.1#max"
PRICE = {"input": 0.07, "cache_read": 0.002, "output": 0.35}  # USD per 1M, lack of cache-write price -> use input price
PROFILES = {
    "freehand": (pathlib.Path.home() / ".config/opencode-freehand", "freehand"),
    "yolo": (pathlib.Path.home() / ".config/opencode-yolo-clean", "yolo"),
}
WORK.mkdir(parents=True, exist_ok=True)

TASKS = {}

TASKS["ping"] = {
    "prompt": "Reply with exactly: OK",
    "starter": {},
    "hidden_test": None,
    "grade": "ping",
}

TASKS["csv"] = {
    "prompt": (
        "Write a program summarize.py in this directory. Running `python3 summarize.py data.csv` must print "
        "one line per category in the format `category: total` where total has exactly two decimal places, "
        "sorted by total descending, and for equal totals by category name ascending. The CSV has a header "
        "`category,amount`. Categories may be quoted fields containing commas. Skip any row whose amount is "
        "empty or cannot be parsed as a number. Use only the Python standard library. data.csv is in this "
        "directory; run your program on it to verify before finishing."
    ),
    "starter": {
        "data.csv": "category,amount\nfood,10.50\n\"travel, misc\",5\nfood,2.50\nmisc,notanumber\ntravel,3\n"
    },
    "hidden_test": '''import subprocess, sys, pathlib
def run(csv_text, tmp_path):
    f = tmp_path/"in.csv"; f.write_text(csv_text)
    r = subprocess.run([sys.executable, "summarize.py", str(f)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return [l for l in r.stdout.strip().splitlines() if l.strip()]
def test_starter(tmp_path):
    r = subprocess.run([sys.executable, "summarize.py", "data.csv"], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert r.stdout.strip().splitlines() == ["food: 13.00", "travel, misc: 5.00", "travel: 3.00"]
def test_skip_and_sum(tmp_path):
    assert run("category,amount\\nx,2\\ny,2\\nx,1\\ny,\\nz,abc\\n", tmp_path) == ["x: 3.00", "y: 2.00"]
def test_tie_alphabetical(tmp_path):
    assert run("category,amount\\nb,1\\na,1\\n", tmp_path) == ["a: 1.00", "b: 1.00"]
''',
    "grade": "pytest",
}

TASKS["lru"] = {
    "prompt": (
        "The file lru.py in this directory implements an LRU cache but its recency tracking is buggy. "
        "Fix it so that: `get(key)` returns the value or -1 when missing, and marks the key as most recently used when found; "
        "`put(key, value)` inserts or updates the key, marks it most recently used, and when inserting a new key would exceed "
        "the capacity, evicts the least recently used key first. Updating an existing key must not evict anything. "
        "When capacity is 0, `put` does nothing and `get` returns -1. Keep the class name `LRUCache` and the `__init__(capacity)`, "
        "`get(key)`, `put(key, value)` signatures. Write a quick test of your own, run it, and fix until it passes before finishing."
    ),
    "starter": {
        "lru.py": '''class LRUCache:
    def __init__(self, capacity):
        self.capacity = capacity
        self.cache = {}
        self.order = []  # least recently used first

    def get(self, key):
        if key not in self.cache:
            return -1
        return self.cache[key]

    def put(self, key, value):
        if self.capacity <= 0:
            return
        if key in self.cache:
            self.cache[key] = value
            return
        if len(self.cache) >= self.capacity:
            oldest = self.order.pop(0)
            del self.cache[oldest]
        self.cache[key] = value
        self.order.append(key)
'''
    },
    "hidden_test": '''from lru import LRUCache
def test_get_refresh_prevents_eviction():
    c = LRUCache(2); c.put(1, 10); c.put(2, 20)
    assert c.get(1) == 10
    c.put(3, 30)
    assert c.get(2) == -1
    assert c.get(3) == 30
    assert c.get(1) == 10
def test_put_update_refreshes():
    c = LRUCache(2); c.put(1, 10); c.put(2, 20); c.put(1, 11); c.put(4, 40)
    assert c.get(2) == -1
    assert c.get(1) == 11
    assert c.get(4) == 40
def test_capacity_zero_and_missing():
    c = LRUCache(0); c.put(1, 1)
    assert c.get(1) == -1
    assert LRUCache(3).get("missing") == -1
''',
    "grade": "pytest",
}

TASKS["logs"] = {
    "prompt": (
        "Write a program analyze_logs.py in this directory. Running `python3 analyze_logs.py app.log` must print: "
        "one line `<LEVEL>: <count>` for each log level present (levels are INFO, WARN, ERROR, DEBUG), with levels sorted "
        "alphabetically; then a final line `top_error: <message>` where <message> is the text after `ERROR ` (the rest of the "
        "line) of the most frequent error message, ties broken by earliest first occurrence. If there are no ERROR lines, print "
        "`top_error: none`. Log lines look like `2026-01-01T10:00:00 INFO server started`. Ignore blank lines. "
        "Use only the Python standard library. Run it on app.log in this directory to verify before finishing."
    ),
    "starter": {
        "app.log": (
            "2026-01-01T10:00:00 INFO server started\n"
            "2026-01-01T10:00:01 ERROR disk full\n"
            "2026-01-01T10:00:02 WARN low memory\n"
            "2026-01-01T10:00:03 ERROR disk full\n"
            "2026-01-01T10:00:04 INFO request handled\n"
            "2026-01-01T10:00:05 ERROR timeout waiting\n"
            "2026-01-01T10:00:06 DEBUG cache miss\n"
        )
    },
    "hidden_test": '''import subprocess, sys
def analyze(text, tmp_path):
    f = tmp_path/"x.log"; f.write_text(text)
    r = subprocess.run([sys.executable, "analyze_logs.py", str(f)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip().splitlines()
def test_starter_file():
    r = subprocess.run([sys.executable, "analyze_logs.py", "app.log"], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert r.stdout.strip().splitlines() == ["DEBUG: 1", "ERROR: 3", "INFO: 2", "WARN: 1", "top_error: disk full"]
def test_no_errors(tmp_path):
    assert analyze("2026-01-01T00:00:00 INFO ok\\n\\n2026-01-01T00:00:01 INFO again\\n", tmp_path) == ["INFO: 2", "top_error: none"]
def test_top_error_tie(tmp_path):
    out = analyze("2026-01-01T00:00:00 ERROR first\\n2026-01-01T00:00:01 ERROR second\\n", tmp_path)
    assert out[-1] == "top_error: first"
''',
    "grade": "pytest",
}

TASKS["retry"] = {
    "prompt": (
        "Implement `call_with_retry` in retry.py in this directory. Signature: "
        "`call_with_retry(fn, attempts=3, base_delay=0.1, sleep=time.sleep)`. It must call `fn()` with no arguments and return "
        "its value on success. If `fn` raises ConnectionError or TimeoutError and attempts remain, wait "
        "`sleep(base_delay * 2**k)` where k is 0 for the wait before the second try, 1 before the third, and so on, then try again. "
        "`attempts` counts total tries; after the last try fails, re-raise that exception. Any other exception must propagate "
        "immediately without sleeping or retrying. Write a quick test with a fake function and a recording fake sleep, run it, "
        "and fix until it passes before finishing."
    ),
    "starter": {
        "retry.py": "import time\n\n\ndef call_with_retry(fn, attempts=3, base_delay=0.1, sleep=time.sleep):\n    raise NotImplementedError\n"
    },
    "hidden_test": '''import pytest
from retry import call_with_retry
def test_succeeds_after_two_failures():
    calls = {"n": 0}; sleeps = []
    def fn():
        calls["n"] += 1
        if calls["n"] < 3: raise ConnectionError("down")
        return "ok"
    assert call_with_retry(fn, attempts=3, base_delay=0.1, sleep=sleeps.append) == "ok"
    assert calls["n"] == 3 and sleeps == [0.1, 0.2]
def test_reraises_after_attempts():
    sleeps = []
    def fn(): raise TimeoutError("t")
    with pytest.raises(TimeoutError):
        call_with_retry(fn, attempts=3, base_delay=0.1, sleep=sleeps.append)
    assert sleeps == [0.1, 0.2]
def test_other_exception_no_retry():
    calls = {"n": 0}; sleeps = []
    def fn():
        calls["n"] += 1; raise ValueError("bad")
    with pytest.raises(ValueError):
        call_with_retry(fn, attempts=3, base_delay=0.1, sleep=sleeps.append)
    assert calls["n"] == 1 and sleeps == []
def test_first_try_success_no_sleep():
    sleeps = []
    assert call_with_retry(lambda: 42, sleep=sleeps.append) == 42 and sleeps == []
''',
    "grade": "pytest",
}

def est_cost(t):
    return (t["input"] * PRICE["input"] + t["cache_write"] * PRICE["input"]
            + t["cache_read"] * PRICE["cache_read"]
            + (t["output"] + t["reasoning"]) * PRICE["output"]) / 1_000_000

def run_arm(task_name, arm):
    task = TASKS[task_name]
    profile, agent = PROFILES[arm]
    work = WORK / f"{task_name}-{arm}"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    for fname, content in task["starter"].items():
        (work / fname).write_text(content)

    env = dict(os.environ)
    for k in ("OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT"):
        env.pop(k, None)
    env.update({
        "OPENCODE_CONFIG_DIR": str(profile),
        "OPENCODE_TEST_HOME": tempfile.mkdtemp(prefix="fh-bench-home-"),
        "OPENCODE_DISABLE_PROJECT_CONFIG": "1",
        "OPENCODE_CONFIG_PROJECT_DISABLE": "1",
        "OPENCODE_DISABLE_CLAUDE_CODE": "1",
        "OPENCODE_DISABLE_AUTOUPDATE": "1",
    })
    cmd = ["opencode", "run", "--standalone", "--auto", "--agent", agent,
           "-m", MODEL, "--format", "json", task["prompt"]]
    t0 = time.time()
    try:
        proc = subprocess.run(cmd, cwd=work, env=env, capture_output=True, text=True, timeout=1200)
        rc, out, err = proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired as e:
        rc, out, err = "timeout", e.stdout or "", e.stderr or ""
    wall = round(time.time() - t0, 1)

    steps = []
    tools = {}
    texts = []
    sid = None
    for line in out.splitlines():
        try:
            d = json.loads(line)
        except Exception:
            continue
        sid = sid or d.get("sessionID")
        ty = d.get("type")
        part = d.get("part") or {}
        if ty == "step_finish":
            steps.append(part)
        elif ty == "tool_use":
            tools[part.get("tool", "?")] = tools.get(part.get("tool", "?"), 0) + 1
        elif ty == "text" and part.get("text"):
            texts.append(part["text"])

    tot = {"input": 0, "output": 0, "reasoning": 0, "cache_read": 0, "cache_write": 0}
    reported = 0.0
    first_input = None
    for s in steps:
        tk = s.get("tokens") or {}
        c = tk.get("cache") or {}
        cur = {"input": tk.get("input", 0), "output": tk.get("output", 0),
               "reasoning": tk.get("reasoning", 0), "cache_read": c.get("read", 0), "cache_write": c.get("write", 0)}
        if first_input is None:
            first_input = cur["input"] + cur["cache_read"] + cur["cache_write"]
        for k in tot: tot[k] += cur[k]
        reported += float(s.get("cost") or 0)

    # grade
    passed, grade_detail = None, ""
    if task["grade"] == "ping":
        passed = bool(texts) and texts[-1].strip() == "OK"
        grade_detail = f"final_text={texts[-1][:40]!r}" if texts else "no text"
    else:
        (work / "test_hidden.py").write_text(task["hidden_test"])
        g = subprocess.run(["uv", "run", "--with", "pytest", "python", "-m", "pytest", "-q", "test_hidden.py"],
                           cwd=work, capture_output=True, text=True, timeout=300)
        tail = (g.stdout + g.stderr).strip().splitlines()
        grade_detail = tail[-1] if tail else ""
        passed = g.returncode == 0

    rec = {
        "task": task_name, "arm": arm, "agent": agent, "model": MODEL,
        "session_id": sid, "wall_s": wall, "exit": rc,
        "model_calls": len(steps), "tool_calls": tools,
        "first_step_input_tokens": first_input,
        "tokens": tot, "reported_cost": round(reported, 6),
        "est_cost_usd": round(est_cost(tot), 6),
        "passed": passed, "grade_detail": grade_detail,
        "final_text_head": (texts[-1][:120] if texts else ""),
    }
    with open(RESULTS, "a") as f:
        f.write(json.dumps(rec) + "\n"); f.flush()
    (work / "run-stdout.jsonl").write_text(out)
    (work / "run-stderr.txt").write_text(err)
    print(f"[{task_name}/{arm}] pass={passed} wall={wall}s calls={len(steps)} tools={tools} "
          f"in={tot['input']} cacheR={tot['cache_read']} out={tot['output']} reasoning={tot['reasoning']} "
          f"est=${rec['est_cost_usd']:.4f} first_full={first_input} :: {grade_detail}", flush=True)
    return rec

def main():
    only = sys.argv[1:] or list(TASKS.keys())
    for t in only:
        for arm in ("freehand", "yolo"):
            run_arm(t, arm)
    print("=== SUMMARY ===")
    recs = [json.loads(l) for l in open(RESULTS)]
    for task in TASKS:
        for arm in ("freehand", "yolo"):
            m = [r for r in recs if r["task"] == task and r["arm"] == arm]
            if not m: continue
            r = m[-1]
            tot = r["tokens"]; full_in = tot["input"] + tot["cache_read"] + tot["cache_write"]
            print(f"{task:6s} {arm:9s} pass={r['passed']} wall={r['wall_s']:>6}s calls={r['model_calls']:>2} "
                  f"tools={sum(r['tool_calls'].values()):>2} full_in={full_in:>7} out+reas={tot['output']+tot['reasoning']:>5} "
                  f"est=${r['est_cost_usd']:.4f} tools_detail={r['tool_calls']}")
    for arm in ("freehand", "yolo"):
        m = [r for r in recs if r["arm"] == arm]
        print(f"TOTAL {arm:9s} passed={sum(1 for r in m if r['passed'])}/{len(m)} "
              f"wall={round(sum(r['wall_s'] for r in m),1)}s calls={sum(r['model_calls'] for r in m)} "
              f"full_in={sum(r['tokens']['input']+r['tokens']['cache_read']+r['tokens']['cache_write'] for r in m)} "
              f"est=${round(sum(r['est_cost_usd'] for r in m),4)}")

if __name__ == "__main__":
    main()
