#!/usr/bin/env python3
"""Frozen-eval gate: manual mean-pool protocol (T1 precedent).

Embeddings computed with raw transformers: tokenize (max_len 256, the
all-MiniLM-L6-v2 ST default), mean-pool last_hidden_state over the
attention mask, L2-normalize, fp32, CPU. Identical code for every
model — that is what makes the head-to-head a gate.

Eval file: chunk2-eval.jsonl, 24 items {anchor, positive, tag,
neg_pool[100]}. Per item: candidates = [positive] + neg_pool; rank of
the positive by cosine similarity to the anchor.

Usage: eval_gate.py <eval.jsonl> <model_dir> [<model_dir> ...]
Prints one JSON object per model.
"""
import json, sys
import torch
from transformers import AutoModel, AutoTokenizer

torch.set_grad_enabled(False)


def load(model_dir):
    tok = AutoTokenizer.from_pretrained(model_dir)
    mdl = AutoModel.from_pretrained(model_dir)
    mdl.eval()
    return tok, mdl


def encode(tok, mdl, texts, batch=32):
    out = []
    for i in range(0, len(texts), batch):
        chunk = texts[i:i + batch]
        enc = tok(chunk, padding=True, truncation=True, max_length=256,
                  return_tensors='pt')
        res = mdl(**enc).last_hidden_state
        mask = enc['attention_mask'].unsqueeze(-1).float()
        summed = (res * mask).sum(1)
        counts = mask.sum(1).clamp(min=1e-9)
        emb = summed / counts
        emb = torch.nn.functional.normalize(emb, p=2, dim=1)
        out.append(emb)
    return torch.cat(out)


def evaluate(tok, mdl, items):
    top1 = top5 = 0
    ranks = []
    for it in items:
        cands = [it['positive']] + it['neg_pool']
        emb = encode(tok, mdl, [it['anchor']] + cands)
        sims = (emb[0:1] @ emb[1:].T).squeeze(0)
        ranked = torch.argsort(sims, descending=True).tolist()
        rank = ranked.index(0) + 1
        ranks.append(rank)
        top1 += rank == 1
        top5 += rank <= 5
    n = len(items)
    return {'n': n, 'top1': round(top1 / n, 4), 'top5': round(top5 / n, 4),
            'ranks': ranks}


def main():
    eval_path = sys.argv[1]
    items = [json.loads(l) for l in open(eval_path)]
    for model_dir in sys.argv[2:]:
        tok, mdl = load(model_dir)
        res = evaluate(tok, mdl, items)
        res['model'] = model_dir
        print(json.dumps(res), flush=True)
        del tok, mdl


if __name__ == '__main__':
    main()
