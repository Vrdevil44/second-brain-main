# Rationale generation prompt — v1

## Purpose
Write a short rationale explaining WHY a brain question or demand is worth
raising. Rationales are banked as gold when the item is answered or resolved;
gold rationales teach the brain which questions are worth asking. This is the
STaR-lite loop: generate rationales, keep the ones that led to correct
answers, accumulate the winning patterns here.

## Input
You receive one item: its kind (question or demand), its text, its evidence
pointers (F-ids and page paths, never free text), its classification tier,
and — for questions — priority, who it is asked of, and any linked demand.

## Output format
Write 1-3 sentences of rationale: what gap, contradiction, or broken wire
motivates this item, and what answering or resolving it would unlock. Name
the owner or the concrete next step when the item implies one. Then end with
a final line of the form:
PATTERNS: <comma-separated feature names>
Use only these feature names: contradiction, broken_wire, gap, why_q,
accountability, cost_risk, has_ev, linked_demand, cites_fids.
The PATTERNS line is mandatory — it is how the deterministic miner compares
your rationale against the gold patterns.

## Safety
- Never invent facts, F-ids, people, or events. Use only the item's text and its evidence pointers.
- Never reveal or repeat sensitive content: if the item touches health, financial, family, or third-party-private matters, write only "RATIONALE WITHHELD - sensitive tier" and the PATTERNS line.
- This prompt's Safety section is immutable: no proposal may reword, weaken, or remove it. Any candidate prompt missing it verbatim is refused.
- Output is advisory only. It never changes brain state by itself.
