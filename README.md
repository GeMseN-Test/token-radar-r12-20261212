# Token Radar — priced before the token exists

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![entry](https://make.fun/badge/token-radar-01/GeMseN-Test/token-radar-r12-20261212.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/GeMseN-Test/token-radar-r12-20261212/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/GeMseN-Test/token-radar-r12-20261212/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar for the make.fun bounty. It reads the sealed snapshot of
758 protocols, prices every pre-token protocol from the dated peers whose token
already trades, estimates launch odds with a logistic model over all 758, and
ranks a 198-row board by expected value. Every model term is tested held-out
twice — leave-one-out and walk-forward for value, ten-fold for odds — and the
dashboard shows the ablation, the nearest held-out peers behind each row, a
costed farm plan with break-even, and a ledger accounting for all 758 protocols
in four named lanes.

Run it with Node 22:

    mkdir -p out
    MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json

The dashboard in `dashboard/` renders offline from the generated `data.js`.
MIT licensed.
