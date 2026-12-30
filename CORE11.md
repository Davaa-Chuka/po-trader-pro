# CORE11 • Next M1 research

Use the existing owner POST /api/otcfeed. The existing worker returns an additional typed field. No extra request. Keep data.decision WAIT. For research.status === 'research', read research.nextM1 (exported NextM1Research in mini-services/po-trader/src/monte-carlo.ts). Inherit source, symbol, historySize and one-step core from research. All timestamps are Unix milliseconds. Show only while asOfMs <= now < nextM1.entryAt. On rollover or unavailable show WAIT and mark any retained estimate historical. Cached snapshots can expire before another fetch is permitted. Never poll or roll the timestamp forward.

At 15:35:38 the last complete body opened at 15:34. The original research.entryAt remains 15:35. The separate nextM1.entryAt is 15:36 and expiresAt is 15:37. Both ignore the entire forming row. No tick time, fill price, T−20 availability or latency is inferred. No scanner, ledger, permission or order changes.

The worker uses 120–500 contiguous closed M1 bars. Match the last closed body's sign against each historical sign with a known second successor, counting that successor's open-to-close direction. Skip the intervening minute. No estimated price. Seeded 10,000 categorical draws summarize this empirical histogram. Ties stay in draws and leave the directional denominator. Fewer than 30 matching non-ties yields wait/insufficient with simulation null. Otherwise require the existing nominal 95% historical Wilson interval to exclude 0.5 for call or put (directional), else wait/uncertain. Dependence and overlapping histories limit this heuristic. Display simulation.upGivenMove as model share among non-ties. The field monteCarloSE describes resampling noise only. calibratedProbability stays null and actionable stays false.

Use coreContext for cross-horizon comparison (core-wait, inconclusive, agree, disagree). The one-step core components and score are correlated context. They have no second vote or independent probability interpretation.

## Offline evidence

Run node tests/codex-core11-replay.mjs FREE.json EUR.json GBP.json on authorized local files. Diagnostics only. Fixed historical clock at :38, same 500-bar cap, 60/40 chronological segments, no fitting. Forecast before reading future rows. Score only exact complete target timestamps, count unmatched targets including end-of-file. Reset history on gaps. WAIT and tie neither reset nor increment a wrong run. Coverage includes ties, accuracy excludes them. Compare the unconditional trailing up share using the same minimum and Wilson criterion. Brier uses all paired modeled non-tie outcomes including WAIT, neutral reference 0.25. Known samples cannot establish performance on new data.

| Data | Scored / unmatched | CALL / PUT / WAIT | Right / wrong / tie | Max wrong / runs >3 | Paired N | Brier model / unconditional |
|---|---|---|---|---|---|---|
| EUR free | 673 / 3 | 0 / 2 / 671 | 1 / 1 / 0 | 1 / 0 | 643 | .251292 / .250695 |
| EUR sandbox | 2457 / 19 | 79 / 17 / 2361 | 46 / 50 / 0 | 5 / 4 | 2372 | .251506 / .249960 |
| GBP sandbox | 2455 / 19 | 137 / 156 / 2162 | 159 / 132 / 2 | 8 / 6 | 2398 | .251194 / .250244 |

No demonstrated improvement. Later segments had 1/2, 1/5 and 87/156 correct among non-tie decisions. No threshold adjustment. See diagnostics.json in the evidence package for split metrics, matched comparisons, bins and sample hashes.

Run GM_BUN_PATH=/absolute/path/to/bun node --test tests/codex-core11.test.mjs and bun tests/codex-core11-route.mjs. The latter invokes the actual POST handler with an in-process synthetic fetch stub and isolated Bun worker. No provider credentials, browser or deployed service required.
