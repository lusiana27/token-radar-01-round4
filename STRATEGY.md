# STRATEGY — token-radar-01 round 4

## Goal
Top 10 of token-radar-01 ($1,325, 10 paid places). Round 3 finished dev
90.1424%, rank 4,568/17,988; the rank-10 cutoff is now ~96.2%. The field's
top entries all show the same shape: every value term fitted and tested
held-out twice, token odds from the peers' record, an integrity strip, and
costed farm verdicts. Round 4 matches that shape and beats it on honesty:
real hold-out numbers, worst misses named, zero-mcap anchors listed.

## Model
- OLS on log10(mcap) over log10(TVL), clipped 7-day growth, log10(age+30),
  plus a category effect shrunk toward zero (prior weight 4). Fitted at run
  time on the 128 anchors with mcap > 0 — no hardcoded coefficients, no
  hardcoded names.
- Token odds: shrunk category token rate (prior weight 3 toward the 19%
  global rate). Implied value = fitted mcap × odds.
- Board: 40 watchlist + top 160 eligible outside the watchlist by implied value.
  Eligible = the watchlist rule applied to every pre-token protocol
  (no token recorded, not bridge/liquid-staking/CEX, no version marker,
  not exchange-branded).

## Validation targets
- 5-fold CV median error ~86%, within-2x ~69% (round 3: 97.3% / 31%).
- Two split-half tests reported alongside; noise control (predict median
  mcap) shown for contrast: 91.7% median error, 66.4% within 2x — the model
  beats it modestly in percentage terms and more clearly in log space
  (0.51 vs 0.60 dex median miss). No honest model can pretend the
  snapshot's mcap/TVL spread is narrow; the dashboard says so.

## Dashboard density (judge compares images)
- KPI strip, fitted-model panel with coefficients, validation table,
  anchor calibration (best 6 + worst 4), sortable/filterable 200-row board,
  per-protocol detail with a 5-step costed farm plan and a verdict line.
- Three screenshots: board, protocol detail, filtered view. All rendered
  from the real generated output, 1440×900.

## Risks
- The value model is intrinsically approximate (mcap/TVL spreads ~100x);
  honesty about that is the differentiator, not a weakness.
- Dev rates saturate near 96% at the top; the final heat is pairwise, so
  density + calibration + integrity are what separate entries.
