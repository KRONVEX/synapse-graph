# Reference 03: Episodic Memory, Distillation & Drift Radar

## 1. Memory Kinds & `state_key` Supersession
Supported kinds: `pitfall`, `decision`, `lesson`, `invariant`, `preference`.
Every memory has a normalized `state_key` (e.g., `pitfall:auth:jwt-clock-skew` or `decision:db:sqlite-wal`):
- **Corroboration:** Saving the same content under the same `state_key` increments `seen_count` and boosts `confidence` (up to `0.99`).
- **Supersession:** Saving updated content under the same `state_key` automatically marks the old entry `status = 'superseded'` (linking `superseded_by = new_id`) so stale rules never contradict new architecture while preserving audit history.
- **30-Day Exponential Decay:** Query ranking blends relevance with `0.5^(ageDays / 30)` and a corroboration boost for recurring pitfalls (`seen_count >= 2`).

## 2. Coding Trace Distillation (`--distill-file`)
Pass any terminal log or agent session transcript to `remember --distill-file <path> --area <subsystem>`:
- Deterministically segments lines into `explore`, `verify`, and `change` phases.
- Pairs recurring errors (`TypeError`, `EPERM`, `ENOENT`, `FAILED`, `AssertionError`) with the subsequent edit or passing command that resolved them.
- Mints deduplicated `pitfall:<area>:<error-slug>` entries automatically.

## 3. FactConflict & Doc-Code Drift Radar (`doctor`)
- **Memory Contradictions (`memory_contradiction`):** Flags opposing directives (`always`/`must`/`use` vs `never`/`avoid`/`disable`) touching the same symbol or subsystem area.
- **Doc-Code Drift (`doc_code_drift`):** Cross-checks every Markdown chunk's backticked file paths against the live codebase index and flags stale references to deleted/renamed files.
- **Memory Drift:** Flags active memories pointing to files that no longer exist in the repository.
