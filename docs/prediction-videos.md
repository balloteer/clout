# Prediction-market submission recordings

Record every product shot from the final APK on a physical Seeker. Keep **Early alpha · Devnet** and **Test SKR** visible. Do not call the crowd split a probability or present demo liquidity as organic activity.

## Demo video — 90–120 seconds

1. **0:00–0:08 — Hook.** Open directly on a strong portrait video. Swipe once to prove the TikTok-style feed. Voice: “Clout turns the short-video feed into a consumer prediction market.”
2. **0:08–0:20 — Calls in the feed.** Show the `CALL IT` chip on a Momentum post and two other posts with likes/comments/backers questions. Voice: “Every video has one exact binary call, with different questions across the feed.”
3. **0:20–0:50 — Make a prediction.** Open the sheet, show the exact 120-Momentum rule, 5/25/50/100 presets, Test SKR balance, crowd split, pool, estimated payout, and action-exclusion disclosure. Select YES, approve in the Seeker wallet, and return to the confirmed position.
4. **0:50–1:05 — Manipulation defense.** Like the same post and open its investment sheet. Voice: “I can still interact, but because I predicted here, my like, comment, and backing cannot move this result.”
5. **1:05–1:20 — Portfolio.** Open Profile. Show Active Calls first, side, stake, entry split, and live split.
6. **1:20–1:40 — Resolution and claim.** Open the pre-resolved market, show observed value, evidence hash/link, winning claim, wallet approval, and increased Test SKR balance.
7. **1:40–1:50 — Close.** Return to the feed. Voice: “Call it before it pops—on Solana, built for Seeker.”

## Technical video — 3–4 minutes

1. **Problem and new work.** State that Clout already embedded SKR-backed post markets in a vertical feed; this hackathon adds Clout Calls, a new end-to-end prediction layer.
2. **Architecture.** Show a single diagram: Seeker wallet → SIWS session → finalized mainnet SGT read → API gatekeeper/trusted resolver → devnet prediction program and SKR vault → public hash-bound evidence/claim.
3. **Program.** Show Config, Market, Position, and vault PDAs; gatekeeper co-sign; one position per SGT hash; frozen metric/rules/windows; checked `u128` parimutuel payout; permissionless finalization; exact VOID refunds.
4. **Resolution.** Show Momentum: `L + 3C + 8B`, where each term counts unique eligible SGT identities. Explain separate prediction, observation, finality and public review windows; creator/predictor/demo exclusions; fail-closed voids; and the alpha's disclosed trusted resolver.
5. **Evidence.** Show canonical evidence JSON, its SHA-256, the matching onchain account, and finalized investment signatures.
6. **Security and testing.** Show account/signer/PDA/token validation, no `init_if_needed`, transfer delta checks, program/integration tests, CU profile, verifiable-build hash, and devnet Explorer links.
7. **Live transaction.** Finish with one real predict or claim approval and Explorer confirmation.

## Pitch-deck video — 2–3 minutes

Use seven slides:

1. **Short video has attention but no signal.** People who spot great content early get no portable reputation or upside.
2. **Clout.** A vertical Seeker feed where people back content and call outcomes with Test SKR.
3. **The loop.** Watch → Call YES/NO → Follow the crowd split → Resolve from verified activity → Claim SKR.
4. **The wedge.** Consumer prediction markets inside the app people already scroll; no separate trading terminal.
5. **Why it is hard to game.** One SGT identity, prediction/measurement separation, predictors cannot affect outcomes, capped contribution, finalized evidence.
6. **Why Solana.** Mobile Wallet Adapter, cheap real-time escrow and settlement, transparent evidence, atomic claims, Seeker identity.
7. **What is new and next.** Four metric templates, onchain parimutuel program, SGT oracle, active-call portfolio, then permissionless market creation and decentralized dispute resolution.

End on the final product screen and slogan: **Seek the best content, win SKR.**
