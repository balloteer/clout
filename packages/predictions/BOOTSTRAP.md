# Devnet prediction bootstrap

The bootstrap creates a Test SKR prediction market for every active feed post. It preserves the first three submission markets with four real escrowed demo positions each and gives every additional market one real YES and one real NO position. It writes signed transaction journals and the database projection under the ignored `.tooling/devnet/predictions-successor/` directory. The script is idempotent and uses finalized onchain state for verification. The separate successor directory preserves the immutable legacy markets and their real user positions.

New manifests calibrate each target from the reviewed first-party Clout seed cohort with `clout-target-v1`. The baseline, predictive mean, uncertainty band, projected eligible audience, and deterministic offset are frozen into the rules hash. Deterministic display likes and preview comments are presentation data only: they create no eligible action rows and never enter calibration or finalized evidence. Existing version-1 manifests remain verifiable because onchain market rules are immutable; the script never silently replaces an already deployed target.

The first three preserved markets ask:

- Red Bull: **Will this video hit 48 Momentum?**
- Zach King: **Will 9 verified Seekers like this?**
- Dude Perfect: **Will 4 verified Seekers join the conversation?**

The remaining feed markets rotate through calibrated Momentum, verified-like, verified-comment and qualified-backer questions. Their targets use the same frozen calibration scheme rather than raw display counters. Demo positions provide visible escrowed liquidity but are excluded from outcome evidence.

The frozen creator for these curated demo posts is the source publisher wallet `HDXHbGGRibekDCYGHABe16PAzKJWezgbwBniG37KBHGp`. That wallet has no SGT, so the market stores the explicit wallet identity `wallet:HDXHbGGRibekDCYGHABe16PAzKJWezgbwBniG37KBHGp`. This string is a wallet identity sentinel, not a real SGT mint. The verified Seeker judge/demo caller is `FHGzadSUagqtU7tFerCuP8xsRyDq6njPgx5992NfPXim`; it remains eligible to predict.

Run after the program is deployed and the required operator variables and four demo wallets are available:

```sh
npm run bootstrap:devnet --workspace @clout/predictions -- run
```

All markets accept calls for 30 days so judges retain entry markets throughout review. After calls lock, Momentum observes for two days, verified likes for four hours, verified comments for 20 minutes, and qualified backers for two hours. The resolver can propose only after the observation and finality windows, and claims remain locked through review.

Validate the generated projection, then import it through the repository interface:

```sh
node --env-file=apps/api/.env.local --import tsx scripts/import-prediction-projection.ts --dry-run
node --env-file=apps/api/.env.local --import tsx scripts/import-prediction-projection.ts --apply
node --env-file=apps/api/.env.local --import tsx scripts/import-prediction-projection.ts --verify
```

Each importer mode first validates every market and position against finalized devnet state. `--dry-run` and `--verify` do not write; `--verify` additionally requires an exact database projection match.
