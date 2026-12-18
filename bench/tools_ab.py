import importlib.util, pathlib, json, os
spec = importlib.util.spec_from_file_location('bench', str(pathlib.Path.home()/".local/share/opencode/freehand/bench-max-1/bench.py"))
bench = importlib.util.module_from_spec(spec); spec.loader.exec_module(bench)
ROOT = pathlib.Path.home() / ".local/share/opencode/freehand/bench-max-1" / "tools-ab"
ROOT.mkdir(parents=True, exist_ok=True)
bench.WORK = ROOT/"runs"; bench.RESULTS = ROOT/"results.jsonl"
bench.WORK.mkdir(parents=True, exist_ok=True)
if bench.RESULTS.exists(): bench.RESULTS.unlink()
bench.PROFILES = {
  "shell": (pathlib.Path.home()/".config/opencode-freehand-shelltest", "freehand"),
  "alltools": (pathlib.Path.home()/".config/opencode-freehand-alltest", "freehand"),
}
batches = [
  ("opencode-go/muse-ember-1.1#high", {"input":0.07,"cache_read":0.002,"output":0.35}),
  ("opencode-go/deepseek-v4.1-flash#high", {"input":0.15,"cache_read":0.003,"output":0.60}),
]
for model, price in batches:
    bench.MODEL = model; bench.PRICE = price
    for arm, tools_env in (("shell","shell"), ("alltools","all")):
        os.environ["FREEHAND_TOOLS"] = tools_env
        bench.run_arm("ping", arm)
        for task in ("csv","lru","logs","retry"):
            bench.run_arm(task, arm)
print("=== TOOLS A/B DONE ===")
for line in open(bench.RESULTS):
    r=json.loads(line); t=r['tokens']
    print(r['model'].split('/')[-1], r['task'], r['arm'], 'pass',r['passed'],'wall',r['wall_s'],'calls',r['model_calls'],'tools',r['tool_calls'],'fullIn',t['input']+t['cache_read']+t['cache_write'],'rea',t['reasoning'],'est',r['est_cost_usd'])
