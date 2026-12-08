# Devnet prediction bootstrap

The bootstrap creates three Test SKR markets and four real escrowed demo positions on each market. It writes signed transaction journals and the database projection under the ignored `.tooling/devnet/predictions/` directory. The script is idempotent and uses finalized onchain state for verification.

The frozen creator for these curated demo posts is the source publisher wallet `HDXHbGGRibekDCYGHABe16PAzKJWezgbwBniG37KBHGp`. That wallet has no SGT, so the market stores the explicit wallet identity `wallet:HDXHbGGRibekDCYGHABe16PAzKJWezgbwBniG37KBHGp`. This string is a wallet identity sentinel, not a real SGT mint. The verified Seeker judge/demo caller is `FHGzadSUagqtU7tFerCuP8xsRyDq6njPgx5992NfPXim`; it remains eligible to predict.

Run after the program is deployed and the required operator variables and four demo wallets are available:

```sh
npm run bootstrap:devnet --workspace @clout/predictions -- run
```

Market 1 stays open for 30 days so judges retain an entry market throughout judging. Market 2 closes after 45 minutes. Market 3 closes after two hours, observes for 20 minutes, then has one minute each for finality and review. The real Seeker wallet must place its recorded prediction on market 3 before that two-hour close. It can claim roughly 2 hours 22 minutes after bootstrap once resolution is submitted and finalized.

Validate the generated projection, then import it through the repository interface:

```sh
node --env-file=apps/api/.env.local --import tsx scripts/import-prediction-projection.ts --dry-run
node --env-file=apps/api/.env.local --import tsx scripts/import-prediction-projection.ts --apply
node --env-file=apps/api/.env.local --import tsx scripts/import-prediction-projection.ts --verify
```

Each importer mode first validates every market and position against finalized devnet state. `--dry-run` and `--verify` do not write; `--verify` additionally requires an exact database projection match.
