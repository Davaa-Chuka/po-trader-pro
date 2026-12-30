# CORE07 decision protocol

Freeze before candidate measurement. Base d2f502f8fb4bed6fa6a294678a6d218a278422fd.
Only signal-engine.ts and indicators.ts may change in production, conditional on failing invariants. No threshold, weight, expiry, provider, UI or execution changes.

Use the two known OTCFeed EUR/USD OTC diagnostic samples separately. Read strictly increasing aligned complete M1 data. Reset on gaps and incomplete rows. Decisions use 120–1000 contiguous prior bars only. News off, threshold 65, expiry 60s, next boundary plus 1s. Compare next open to close. No execution price, payout, latency, profitability, probability calibration or preview reconstruction. An observed tie is a signal for coverage but excluded from accuracy. Null accuracy means zero decided samples. The score is heuristic.

Split eligible opportunities chronologically at floor(50%) and floor(75%) per sample. Preserve prior context at cuts. Report opportunities, CALL, PUT, WAIT, correct, wrong, ties, coverage and decided accuracy for each part and overall. Also group by regime, side and score band. Neither sample is an independent holdout. Do not optimize on either. GM must test the frozen SHA on unseen history before making predictive claims.

Run node tests/codex-core07-walk.mjs FREE.json SANDBOX.json with private local files. Compare the same harness against both commits and verify input hashes. Do not commit raw data.
