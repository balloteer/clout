# Clout Calls acceptance

## Program accounting

- Config can be initialized once and binds admin, resolver, gatekeeper, SKR mint, and token program.
- Only the admin creates a market; invalid windows, stake bounds, target, review delay, or mint fail.
- A prediction requires the user and configured gatekeeper signatures.
- Position PDA uniqueness is based on market plus the domain-separated SGT identity hash.
- One identity cannot enter from a second wallet, add stake later, or switch sides; its one-shot call is capped at 100 SKR.
- The creator wallet, resolver, and gatekeeper cannot enter their own market.
- Prediction after lock fails; resolution before observation cutoff fails; finalization before the review delay fails.
- SKR deposited equals the stake and the vault mint/program/authority are validated.
- YES is derived only from `observed >= target`; the resolver never supplies a winning side.
- Winning claims use checked `u128` pro-rata math, cannot be claimed twice, and distribute the final rounding remainder to the last winning claim.
- VOID returns the exact stake. One-sided and under-participated markets void at finalization.
- A losing position cannot claim. A claim cannot redirect funds to another owner.

## Oracle integrity

- The alpha discloses its trusted resolver. Canonical evidence and its onchain hash make a dishonest proposal detectable; they do not constitute a permissionless dispute mechanism.

- Only a freshly verified SGT mint becomes an outcome identity or prediction identity.
- SGT identity binding is unique and survives wallet changes.
- Creator, predictor, demo/system, unverified, and blocked identities are excluded.
- Predictors can still use normal social and investment actions, but those actions add zero to the market metric.
- Like/unlike history reconstructs active state at cutoff without relying on the current `likes` row alone.
- More comments by one identity do not increase the metric; short or blank-normalized comments do not qualify.
- Qualified backing uses uncapped finalized Clout events, net buys minus sells, a frozen minimum, and excludes demo activity.
- Raw pool activity, direct transfers, confirmed-only events, and latest-100 route payloads never resolve a market.
- Momentum exactly equals unique likers plus three times unique commenters plus eight times unique qualified backers.
- Evidence JSON is canonical and auditable against the operator ledger; its SHA-256 equals the onchain hash.
- Incomplete coverage, indexer lag, post removal, or invalid rules produce VOID after the recovery window.

## Transaction durability

- A server-built intent is wallet-bound and immutable.
- The signed signature is registered idempotently with the API before broadcast.
- A different signature, wallet, or completed intent cannot overwrite the registration.
- If signature registration fails, the client does not broadcast.
- App restart restores the same pending transaction and can reconcile it without rebuilding or resending.
- Confirmation validates the exact stored transaction, token delta, program, accounts, and instruction.

## Mobile flow

- The feed remains one full Seeker-height snap per swipe with audible playback by default.
- A compact call chip fits above the caption without covering the existing eye, like, comment, save, or share controls.
- The chip and sheet call the split a crowd view/split, not a probability.
- Exact target, rule, source, lock time, measurement end, and manipulation exclusion are visible before approval.
- YES/NO, 5/25/50/100/MAX, available SKR, current pool, estimated payout, and pending state fit the Seeker viewport.
- The UI prevents a stake below 5 SKR, above 100 SKR, above balance, after lock, or on the opposite side of an existing position.
- Profile shows active calls before saved content, with side, stake, entry split, live split, result, payout, and claim state.
- Resolved evidence is reachable. VOID is labeled as a refund rather than a win/loss.
- Offline preview stays usable; connected catalog likes reach the API instead of remaining device-local.

## Demo release

- The program and source are verifiably built and deployed only to devnet.
- Three selected portrait posts show an open Momentum market, an observing single-metric market, and a finalized claimable market.
- Both sides contain real escrowed mock SKR. Operator seed positions and actions are labeled demo liquidity/activity.
- A physical Seeker completes connect, predict, profile, result, claim, and post-backing flows against the public API.
- Public API health, readiness, feed, prediction, evidence, maintenance, upload, investment, faucet, and portfolio paths work after a cold start.
- The signed APK points to the public HTTPS API and carries a new version/versionCode.
- Technical, demo, and pitch-deck recordings use this build and show devnet/Test SKR labels.
