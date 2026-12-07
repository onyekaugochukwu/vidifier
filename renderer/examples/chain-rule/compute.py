"""Compute every number the scene shows, using PyTorch autograd.

Dataset: 36 taxi rides (miles m, fare F), our own synthetic data.
Ride 0 is pinned to m=1.38, F=11.40 so the one-ride walkthrough is comparable.
"""
import json
import torch

torch.manual_seed(7)
n = 36
m = torch.round((torch.rand(n) * 9 + 0.5) * 100) / 100           # 0.5 to 9.5 miles
F = torch.round((3.0 + 2.4 * m + torch.randn(n) * 1.2) * 100) / 100
m[0], F[0] = 1.38, 11.40

w = torch.tensor(1.0, requires_grad=True)
b = torch.tensor(0.0, requires_grad=True)

pred = w * m + b
miss = pred - F
sq = miss ** 2
loss = sq.mean()

# Walk the real autograd graph from the loss back to the leaves
names = []
fn = loss.grad_fn
while fn is not None:
    names.append(type(fn).__name__)
    nxt = [f for f, _ in fn.next_functions if f is not None and type(f).__name__ != "AccumulateGrad"]
    fn = nxt[0] if nxt else None

loss.backward()

# One ride, leaving out the mean's 1/36 (as the scene does)
w1 = torch.tensor(1.0, requires_grad=True)
b1 = torch.tensor(0.0, requires_grad=True)
one = (w1 * m[0] + b1 - F[0]) ** 2
one.backward()

r = lambda x: round(float(x.detach() if hasattr(x, "detach") else x), 2)
out = {
    "m0": r(m[0]), "F0": r(F[0]),
    "pred0": r(pred[0]), "miss0": r(miss[0]),
    "loss": r(loss),
    "graph": names,                     # loss -> leaves
    "one_grad_w": r(w1.grad), "one_grad_b": r(b1.grad),
    "mean_grad_w": r(w.grad), "mean_grad_b": r(b.grad),
    "n": n,
}
# chain-rule check: one-ride grads must equal 2*miss*m and 2*miss
assert abs(out["one_grad_w"] - round(2 * float(miss[0]) * float(m[0]), 2)) < 0.011
assert abs(out["one_grad_b"] - round(2 * float(miss[0]), 2)) < 0.011
import sys
json.dump(out, open(sys.argv[1] if len(sys.argv) > 1 else "numbers.json", "w"), indent=2)
print(json.dumps(out, indent=2))
