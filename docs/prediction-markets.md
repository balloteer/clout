# Clout Predictions

Clout adds one binary prediction to every active feed post. The product wedge is a consumer prediction market embedded directly in a short-video feed: watch a post, call YES or NO with devnet SKR, follow the crowd split, then claim the payout after resolution.

All value transfers and program state live on Solana devnet. The only mainnet operation is a read-only Seeker Genesis Token check used to bind a wallet session to one physical Seeker identity.

## Market questions

The program supports a generic metric and target. The app launches curated questions from four templates:

| Metric              | Feed copy                                          | Exact value                                                                                                |
| ------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `momentum`          | Will this video hit **N Momentum**?                | `unique likers + 3 × unique commenters + 8 × qualified backers`                                            |
| `unique_likers`     | Will **N verified Seekers** like this?             | New eligible identities whose like remains active at cutoff                                                |
| `unique_commenters` | Will **N verified Seekers** join the conversation? | New eligible identities with at least one qualifying comment                                               |
| `qualified_backers` | Will **N verified Seekers** back this post?        | Eligible identities adding at least the configured net finalized SKR backing during the observation window |

Each identity contributes at most one like, one comment, and one qualified-backer unit. A Momentum identity can therefore contribute at most 12 points. Raw views, raw comment count, and gross SKR volume never resolve a market.

The exact rule, target, cutoff, source, and edge cases must be visible before a user predicts. `final value >= target` resolves YES.

### Target calibration

Targets are not round-number guesses and do not use like or comment counters reported by X, YouTube, or another upstream platform. Market creation accepts a frozen first-party Clout baseline containing the eligible audience and the unique eligible likers, commenters, and qualified backers observed in a comparable window. It uses a Jeffreys-prior beta-binomial posterior predictive distribution for each identity count. Momentum combines the component means and weighted variances with the published `1 + 3 + 8` formula.

The target is placed within `±0.20` standard deviations of the predictive mean. A domain-separated hash of the Clout post ID and metric chooses that small deterministic offset, so thresholds vary without moving outside the uncertain region to manufacture a desired outcome. The manifest freezes the baseline source, expected value, one-standard-deviation band, projected eligible audience, offset, and algorithm version inside the hashed market rules. This makes the number explainable and reproducible while keeping it independent of prediction-pool stakes.

The current devnet seed cohort is explicitly labeled reviewed demo calibration data. Production market creation must replace it with a timestamped first-party eligible-activity snapshot; demo/system identities, post creators, predictors, blocked identities, and upstream counters cannot enter that snapshot.

## Phases

Markets use separate prediction and measurement windows:

1. `OPEN`: users can stake YES or NO.
2. `OBSERVING`: prediction is locked and eligible activity is measured.
3. `PROPOSED`: the trusted Clout resolver has published the observed value and evidence hash; claims remain locked during a public review and finality delay.
4. `FINALIZED`: YES or NO positions can claim.
5. `VOID`: all positions can reclaim their stake.

Events use a half-open window: `observation_start <= server_time < observation_end`. Resolution waits for a finality grace period. Thresholds and rules cannot change after market creation.

## Settlement

The market is a fully collateralized, zero-fee parimutuel pool. SKR moves into a program-controlled vault when a prediction is placed.

```text
payout = floor(user winning stake × total pool / winning pool)
```

The implementation uses checked `u128` intermediate arithmetic. Users make one fixed, immutable call per market. They cannot add stake later, switch sides, sell a position, or use leverage. Frozen minimum and maximum stake bounds limit spam and manipulation incentive. The UI calls the live value a **crowd split**, not a calibrated probability.

A market is void if either side has no stake, participation is below the frozen minimum, data coverage is incomplete, the indexer has not reached the cutoff, evidence cannot be audited against the operator ledger, the post is removed, rules are invalid, the cutoff overlaps a material outage, or escrow/configuration is inconsistent.

## Identity and manipulation controls

The authenticated wallet proves control through the existing single-use Sign-In With Solana challenge. Before a prediction or eligible outcome action, the API performs a fresh read-only mainnet check for an authentic SGT and stores its mint as the identity.

The following identities never affect an outcome:

- the post creator;
- every identity that predicted YES or NO on that market;
- demo and system identities;
- unverified or moderation-blocked identities.

Uniqueness is enforced by SGT identity, not wallet or `.skr` name. Each market accepts one position per SGT identity even if the SGT later moves wallets. Likes, comments, and backing events snapshot the verified SGT mint and policy version at action time.

Predictors may still like, comment, or back the video, but those actions are explicitly excluded from resolution. This prevents a user from placing a prediction and then directly pushing the metric toward the chosen outcome. A second physical device or colluding user cannot be eliminated completely; the rules increase its cost and leave an auditable identity trail.

## Outcome sources

### Likes

Count identities that created a like during the observation window and still have it active at cutoff. An unlike removes the contribution. Likes present before the baseline do not count.

### Comments

Count identities with at least one server-accepted, nonremoved comment of eight or more non-whitespace characters created during the observation window. Extra comments add nothing.

### Qualified backing

Count identities whose finalized Clout investment events add at least the market's configured net SKR backing during the observation window. Net backing is finalized buys minus finalized sells within that window; pre-window holdings do not count. Demo events, direct token transfers, raw pool volume, and activity outside the Clout intent/indexer path do not count.

## Evidence

The resolver produces canonical JSON with:

- market and post IDs;
- frozen metric, target, windows, and eligibility policy version;
- baseline and final value;
- excluded and eligible identity counts;
- finalized backing signatures and slots when applicable;
- data-coverage status, outcome, and query/schema version.

The SHA-256 hash of that JSON is stored onchain. The API returns the matching evidence and hash. The trusted Clout resolver can propose a value only after the observation window and finality grace period. Finalization is allowed only after a public review delay. The program computes YES or NO from the frozen target and proposed value, but the program cannot independently verify the offchain social count. The resolver therefore remains a disclosed trust boundary: its proposal is detectable against the canonical evidence, but this alpha does not yet provide a permissionless onchain dispute court.

## Onchain accounts

- `Config` PDA: admin, resolver, SKR mint, token program, market counter, canonical bump.
- `Market` PDA: config, post hash, metric, target, backing threshold, windows, review delay, stake cap, minimum participants, totals, participants, proposal/evidence, state, canonical bump, vault bump.
- `Position` PDA: market, owner wallet, SGT identity hash, side, stake, claimed flag, entry crowd split, canonical bump.
- Market SKR vault: token account controlled by a market vault-authority PDA.

Program instructions:

- `initialize_config`
- `create_market`
- `place_prediction`
- `propose_resolution`
- `finalize_resolution`
- `void_market`
- `claim`

Every signer, owner, PDA, mint, token program, and token account is validated. Canonical bumps are stored and reused. Token movement uses `transfer_checked`; the program does not use `init_if_needed`, unchecked arithmetic, `unwrap`, or `expect` outside tests.

## App API

The API returns one hydrated prediction view so every screen uses the same accounting:

```text
id, postId, title, metric, target, backingThreshold, phase,
predictionClosesAt, observationEndsAt,
yesStake, noStake, yesBps, participantCount,
minStake, maxStake, quoteDecimals, demo,
outcome, observedValue, evidenceHash,
position { side, stake, entryYesBps, claimable, claimed }
```

Routes:

- `GET /v1/predictions/:id` returns a market and the authenticated viewer's position.
- `GET /v1/predictions/portfolio` returns active calls first, followed by resolved calls.
- `POST /v1/predictions/:id/build` with `{ side, amount }` prepares an exact wallet transaction.
- `POST /v1/predictions/:id/claim/build` prepares an exact claim transaction.
- `POST /v1/intents/:id/signature` registers the signed transaction signature durably before the client broadcasts it.

Feed post DTOs include a compact prediction summary. The API stores each server-built transaction envelope and reconciles only that stored intent after broadcast; it never trusts transaction details resubmitted by the client.

## Demo state

The submission build includes 59 real devnet markets, one for every active feed post. The first three preserved markets demonstrate:

- an open Momentum market with both sides funded;
- an observing Like Magnet or Backer Breakout market;
- a finalized market with an unclaimed winning position.

Any operator-created seed positions are real escrowed SKR and visibly labeled `Demo liquidity` in API evidence and UI. Seed activity does not count toward the post outcome.

## Sources

- [Solana hackathon brief](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)
- [Solana finality](https://solana.com/developers/docs/defi/finality)
- [Solana Mobile Seeker](https://solanamobile.com/seeker)
- [Kalshi market rules](https://help.kalshi.com/en/articles/13823822-market-rules)
- [Polymarket resolution](https://help.polymarket.com/en/articles/13364518-how-are-prediction-markets-resolved)
- [Polymarket integrity](https://polymarket.com/transparency)
- [UMA oracle overview](https://uma.vote/docs/protocol-overview/how-does-umas-oracle-work/)
- [Outcome manipulation in prediction markets](https://ijcai.org/proceedings/2016/30)
- [Dynamic parimutuel market paper](https://dpennock.com/papers/pennock-ec-2004-dynamic-parimutuel.pdf)
