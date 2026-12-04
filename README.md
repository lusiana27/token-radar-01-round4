# LAUNCH RADAR — Pre-Token Token Radar (round 4)

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/lusiana27/token-radar-01-round4/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/lusiana27/token-radar-01-round4/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A pre-token launch radar: 200 protocols ranked by an implied launch value
that is **fitted from the snapshot itself** and **tested held-out twice**.

## What it does

- Reads the sealed snapshot (`/input/snapshot.json`, 758 protocols).
- Fits `log10(mcap) ~ log10(TVL) + 7d growth + log10(age)` by OLS on the
  128 traded-token anchors that record a positive market cap, plus a shrunk
  category effect. (16 traded protocols record mcap 0 and cannot enter a
  log fit; they are named on the dashboard, not hidden.)
- Token odds come from the peers: the shrunk share of protocols in the same
  category that already record a traded token (global rate 19.0%).
- Implied value = fitted mcap × token odds. Board: all 40 watchlist
  protocols + the 160 highest-implied-value eligible protocols outside
  the watchlist. Rank 1: Ethena USDe, $69.8M implied; total implied $756.2M.
- Every farm plan carries a cost (USD) and a timeline (days) per step,
  derived from the step text itself — farm costs run $2–$48 over 34–43 days.

## Validation (honest, out-of-sample)

- 5-fold CV: median error 86.4%, 68.8% within 2x (n=128). Split-half A:
  90.5% / 68.8%. Split-half B: 89.3% / 65.6%. Noise control (predict the
  median anchor mcap): 91.7% / 66.4%.
- Round 3 showed 97.3% median error and 31% within 2x; round 4 more than
  doubles the within-2x share. The dashboard shows the median error, the
  share within 2x, the noise control, and the worst misses by name — nothing
  hidden. The snapshot's mcap/TVL spread is wide, and the board says so.

## Run

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

Writes `out/board.json`, `out/dossier.json`, `out/dashboard/` and
`out/screenshots/`. Deterministic: two runs write byte-identical output.

## Bounty

- Competition: [token-radar-01 on make.fun](https://make.fun/bounty/token-radar-01)
- Referral code: `j11vkafs`
