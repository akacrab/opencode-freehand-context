import importlib.util, pathlib, json
spec = importlib.util.spec_from_file_location('bench', str(pathlib.Path.home()/".local/share/opencode/freehand/bench-max-1/bench.py"))
bench = importlib.util.module_from_spec(spec); spec.loader.exec_module(bench)
ROOT = pathlib.Path.home() / ".local/share/opencode/freehand/bench-max-1" / "effort-sweep-2"
ROOT.mkdir(parents=True, exist_ok=True)
bench.WORK = ROOT/"runs"
bench.RESULTS = ROOT/"results.jsonl"
bench.WORK.mkdir(parents=True, exist_ok=True)
if bench.RESULTS.exists(): bench.RESULTS.unlink()
for effort in ("medium","low","minimal"):
    bench.MODEL = f"opencode-go/muse-ember-1.1#{effort}"
    bench.run_arm("ping", "freehand")
    for task in ("csv","lru","logs","retry"):
        bench.run_arm(task, "freehand")
print("=== SWEEP2 DONE ===")
for line in open(bench.RESULTS):
    r=json.loads(line); t=r['tokens']
    print(r['task'], r['model'].split('/')[-1], 'pass',r['passed'],'wall',r['wall_s'],'calls',r['model_calls'],'tools',sum(r['tool_calls'].values()),'fullIn',t['input']+t['cache_read']+t['cache_write'],'out',t['output'],'rea',t['reasoning'],'est',r['est_cost_usd'])
