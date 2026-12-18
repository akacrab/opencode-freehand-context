import importlib.util, pathlib, json
spec = importlib.util.spec_from_file_location('bench', str(pathlib.Path.home()/".local/share/opencode/freehand/bench-max-1/bench.py"))
bench = importlib.util.module_from_spec(spec); spec.loader.exec_module(bench)
ROOT = pathlib.Path.home() / ".local/share/opencode/freehand/bench-max-1" / "deepseek-sweep"
ROOT.mkdir(parents=True, exist_ok=True)
bench.WORK = ROOT/"runs"
bench.RESULTS = ROOT/"results.jsonl"
bench.WORK.mkdir(parents=True, exist_ok=True)
if bench.RESULTS.exists(): bench.RESULTS.unlink()
# DeepSeek V4.1 Flash Go list prices (off-peak base): $/1M
bench.PRICE = {"input": 0.15, "cache_read": 0.003, "output": 0.60}
configs = [
    ("opencode-go/deepseek-v4.1-flash", "default"),
    ("opencode-go/deepseek-v4.1-flash#low", "low"),
    ("opencode-go/deepseek-v4.1-flash#high", "high"),
    ("opencode-go/deepseek-v4.1-flash#max", "max"),
]
for model, label in configs:
    bench.MODEL = model
    bench.run_arm("ping", "freehand")
    for task in ("csv","lru","logs","retry"):
        bench.run_arm(task, "freehand")
print("=== DEEPSEEK SWEEP DONE ===")
for line in open(bench.RESULTS):
    r=json.loads(line); t=r['tokens']
    print(r['task'], r['model'].split('/')[-1], 'pass',r['passed'],'wall',r['wall_s'],'calls',r['model_calls'],'tools',sum(r['tool_calls'].values()),'fullIn',t['input']+t['cache_read']+t['cache_write'],'out',t['output'],'rea',t['reasoning'],'est',r['est_cost_usd'],'exit',r['exit'])
