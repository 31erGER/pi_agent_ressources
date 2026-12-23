
### 2026-12-23 13:48 · PLAN
- Plan v6: thinking stats directly under the thinking block via registerMarkdownTransformer on assistant-thinking (in-memory map keyed by thinking text). v5 appendEntry flush rejected by user (lands after response/tool execution). Previous plan archived as .pi/archive/PLAN_2026-12-23_1246.md (completed 4/4). Baseline: .pi/baseline/2026-12-23_1347/.
- DECISION (pending confirmation): accept trade-offs — line inside thinking markdown (italic, hidden with block), in-memory only (lost on restore), truncated blocks may drop.

### 2026-12-23 13:55 · DECISION
- User pivoted from transformer placement to enriching the after-message line with message stats. Transformer plan archived as superseded (.pi/archive/PLAN_2026-12-23_1347.md). Implemented v6 instead: messageStats() attached at message_end; 94 tests pass, typecheck + loader clean.
