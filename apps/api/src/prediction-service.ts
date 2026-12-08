import { createHash } from 'node:crypto'
import {
  ApiError,
  type IndexedEvent,
  type PredictionEvidence,
  type PredictionMarket,
  type PredictionPosition,
  type PredictionSide,
  type Repository,
  type TransactionIntent,
} from './domain.js'
import type { SeekerVerifier } from './seeker.js'
import { buildPredictionEvidence } from './prediction-evidence.js'

export interface PredictionTransactionEnvelope {
  /** Set only when replaying an already persisted prepared intent. */
  intentId?: string
  transactionBase64: string
  messageBase64: string
  blockhash: string
  lastValidBlockHeight: number
  owner: string
  cluster: 'devnet'
  simulation: { unitsConsumed: number | null; slot: number }
  marketId: string
  sgtMint: string
  side?: PredictionSide
  amount?: string
}

export type PredictionReconciliation =
  | { status: 'pending' | 'expired'; signature: string }
  | { status: 'failed'; signature: string; error: unknown }
  | {
      status: 'confirmed'
      signature: string
      slot: number
      market: PredictionMarket
      position: PredictionPosition
    }

/** Adapter boundary implemented by packages/predictions once its IDL is available. */
export interface PredictionAdapter {
  buildPrediction(input: {
    market: PredictionMarket
    owner: string
    sgtMint: string
    identityHash: string
    side: PredictionSide
    amount: string
    priorPosition: PredictionPosition | null
  }): Promise<PredictionTransactionEnvelope>
  buildClaim(input: {
    market: PredictionMarket
    position: PredictionPosition
    owner: string
  }): Promise<PredictionTransactionEnvelope>
  reconcile(input: {
    signature: string
    transaction: PredictionTransactionEnvelope
    kind: 'prediction-stake' | 'prediction-claim'
  }): Promise<PredictionReconciliation>
  hydrateForResolution(market: PredictionMarket): Promise<{
    market: PredictionMarket
    positions: PredictionPosition[]
    coverageComplete: boolean
  }>
  hydrateEventTimes?(events: IndexedEvent[]): Promise<IndexedEvent[]>
  coverage?(market: PredictionMarket): Promise<boolean>
  proposeResolution?(input: {
    market: PredictionMarket
    evidence: PredictionEvidence
  }): Promise<PredictionMarket>
  voidMarket?(input: { market: PredictionMarket; evidence: PredictionEvidence }): Promise<PredictionMarket>
  finalizeResolution?(market: PredictionMarket): Promise<PredictionMarket>
}

export interface PredictionPositionView {
  side: PredictionSide
  stake: string
  entryYesBps: number
  claimable: string
  claimed: boolean
}
export interface PredictionView {
  id: string
  postId: string
  title: string
  metric: PredictionMarket['metric']
  target: number
  backingThreshold: string
  phase: PredictionMarket['phase']
  predictionClosesAt: string
  observationEndsAt: string
  yesStake: string
  noStake: string
  yesBps: number
  participantCount: number
  yesParticipants: number
  noParticipants: number
  minParticipantsPerSide: number
  minStake: string
  maxStake: string
  quoteDecimals: number
  demo: boolean
  outcome: PredictionMarket['outcome']
  /** Live eligible metric value through the current observation cutoff. */
  currentValue: number | null
  observedValue: number | null
  evidenceHash: string | null
  targetCalibration: NonNullable<PredictionMarket['rules']>['targetCalibration'] | null
  position: PredictionPositionView | null
}

export const seekerIdentityHash = (sgtMint: string) =>
  createHash('sha256').update('clout:sgt-identity:v1\0').update(sgtMint).digest('hex')
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

const units = (value: string) => {
  if (!/^\d+$/.test(value))
    throw new ApiError(400, 'INVALID_AMOUNT', 'Amount must use integer Test SKR units.')
  return BigInt(value)
}

export class PredictionService {
  constructor(
    readonly repository: Repository,
    readonly adapter: PredictionAdapter,
    readonly seeker: SeekerVerifier,
    private readonly now: () => number = Date.now,
  ) {}

  private async identity(wallet: string) {
    let result: Awaited<ReturnType<SeekerVerifier['check']>>
    try {
      result = await this.seeker.check(wallet)
    } catch {
      throw new ApiError(503, 'VERIFICATION_UNAVAILABLE', 'Seeker verification is temporarily unavailable.')
    }
    if (!result.hasSGT || !result.mintAddress)
      throw new ApiError(403, 'SEEKER_REQUIRED', 'A verified Seeker Genesis Token is required.')
    const checkedAt = new Date(this.now()).toISOString()
    const prior = await this.repository.getSeekerIdentity(wallet)
    if (prior?.moderationBlocked)
      throw new ApiError(403, 'IDENTITY_BLOCKED', 'This Seeker identity cannot use prediction markets.')
    const bound = await this.repository.bindSeekerIdentity({
      wallet,
      sgtMint: result.mintAddress,
      verifiedAt: prior?.sgtMint === result.mintAddress ? prior.verifiedAt : checkedAt,
      lastCheckedAt: checkedAt,
      moderationBlocked: prior?.moderationBlocked ?? false,
    })
    if (bound.moderationBlocked)
      throw new ApiError(403, 'IDENTITY_BLOCKED', 'This Seeker identity cannot use prediction markets.')
    return result.mintAddress
  }

  private viewOf(market: PredictionMarket, position: PredictionPosition | null): PredictionView {
    const total = BigInt(market.yesStake) + BigInt(market.noStake)
    const yesBps = total === 0n ? 5000 : Number((BigInt(market.yesStake) * 10000n) / total)
    const phase =
      market.phase === 'open' && Date.parse(market.predictionClosesAt) <= this.now()
        ? 'observing'
        : market.phase
    return {
      id: market.id,
      postId: market.postId,
      title: market.title,
      metric: market.metric,
      target: market.target,
      backingThreshold: market.backingThreshold,
      phase,
      predictionClosesAt: market.predictionClosesAt,
      observationEndsAt: market.observationEndsAt,
      yesStake: market.yesStake,
      noStake: market.noStake,
      yesBps,
      participantCount: market.participantCount,
      yesParticipants: market.yesParticipants,
      noParticipants: market.noParticipants,
      minParticipantsPerSide: market.minParticipantsPerSide,
      minStake: market.minStake,
      maxStake: market.maxStake,
      quoteDecimals: market.quoteDecimals,
      demo: market.demo,
      outcome: market.outcome,
      currentValue: market.observedValue,
      observedValue: market.observedValue,
      evidenceHash: market.evidenceHash,
      targetCalibration: market.rules?.targetCalibration ?? null,
      position: position && {
        side: position.side,
        stake: position.stake,
        entryYesBps: position.entryYesBps,
        claimable: this.claimable(market, position),
        claimed: position.claimed,
      },
    }
  }

  private claimable(market: PredictionMarket, position: PredictionPosition) {
    if (position.claimed) return '0'
    if (market.phase === 'void' || market.outcome === 'void') return position.stake
    if (market.phase !== 'finalized' || market.outcome !== position.side) return '0'
    const total = BigInt(market.yesStake) + BigInt(market.noStake)
    const winning = BigInt(position.side === 'yes' ? market.yesStake : market.noStake)
    return winning === 0n ? '0' : ((BigInt(position.stake) * total) / winning).toString()
  }

  async view(id: string, wallet?: string): Promise<PredictionView> {
    const market = await this.repository.getPredictionMarket(id)
    if (!market) throw new ApiError(404, 'PREDICTION_NOT_FOUND', 'Prediction market not found.')
    const [position, currentValue] = await Promise.all([
      wallet ? this.repository.getPredictionPosition(id, wallet) : Promise.resolve(null),
      this.currentValue(market),
    ])
    return { ...this.viewOf(market, position), currentValue }
  }

  private async currentValue(market: PredictionMarket) {
    if (market.observedValue !== null) return market.observedValue
    const now = new Date(this.now()).toISOString()
    if (now <= market.observationStartsAt) return 0
    const cutoff = now < market.observationEndsAt ? now : market.observationEndsAt
    const [positions, actions, events] = await Promise.all([
      this.repository.listPredictionPositions(market.id),
      this.repository.listSocialActions(market.postId, cutoff),
      this.repository.listPredictionEvents(market.postId, market.observationStartsAt, cutoff),
    ])
    return buildPredictionEvidence({
      market,
      positions,
      actions,
      events,
      // Coverage affects final settlement only. The live counter is explicitly
      // provisional and can still be displayed while evidence is arriving.
      coverageComplete: true,
    }).observedValue
  }

  async forPost(postId: string, wallet?: string) {
    const market = await this.repository.getPredictionMarketForPost(postId)
    return market ? this.view(market.id, wallet) : null
  }

  async forPosts(postIds: string[], wallet?: string) {
    const [markets, positions] = await Promise.all([
      this.repository.listPredictionMarketsForPosts(postIds),
      wallet ? this.repository.listWalletPredictionPositions(wallet) : Promise.resolve([]),
    ])
    const positionByMarket = new Map(positions.map((position) => [position.marketId, position]))
    return new Map(
      markets.map((market) => [market.postId, this.viewOf(market, positionByMarket.get(market.id) ?? null)]),
    )
  }

  async evidence(id: string) {
    if (!(await this.repository.getPredictionMarket(id)))
      throw new ApiError(404, 'PREDICTION_NOT_FOUND', 'Prediction market not found.')
    const evidence = await this.repository.getPredictionEvidence(id)
    if (!evidence) throw new ApiError(404, 'EVIDENCE_NOT_FOUND', 'Resolution evidence is not available yet.')
    return evidence
  }

  async portfolio(wallet: string) {
    const positions = await this.repository.listWalletPredictionPositions(wallet)
    const views = await Promise.all(positions.map((position) => this.view(position.marketId, wallet)))
    const marketById = new Map(
      (await this.repository.listPredictionMarkets()).map((market) => [market.id, market]),
    )
    const resolvedAt = (view: PredictionView) => {
      const market = marketById.get(view.id)
      return market?.challengeEndsAt ?? market?.observationEndsAt ?? ''
    }
    const active = views
      .filter((view) => !['finalized', 'void'].includes(view.phase))
      .sort((a, b) => compare(a.predictionClosesAt, b.predictionClosesAt) || compare(a.id, b.id))
    const history = views
      .filter((view) => ['finalized', 'void'].includes(view.phase))
      .sort((a, b) => compare(resolvedAt(b), resolvedAt(a)) || compare(a.id, b.id))
    const scored = history.filter((view) => view.outcome === 'yes' || view.outcome === 'no')
    const correct = scored.filter((view) => view.position?.side === view.outcome).length
    let streak = 0
    for (const view of scored) {
      if (view.position?.side !== view.outcome) break
      streak++
    }
    return {
      active,
      history,
      ...(scored.length ? { accuracyBps: Math.floor((correct * 10000) / scored.length), streak } : {}),
    }
  }

  async buildPrediction(id: string, wallet: string, side: PredictionSide, amount: string) {
    if (side !== 'yes' && side !== 'no') throw new ApiError(400, 'INVALID_SIDE', 'Choose YES or NO.')
    const market = await this.repository.getPredictionMarket(id)
    if (!market) throw new ApiError(404, 'PREDICTION_NOT_FOUND', 'Prediction market not found.')
    if (market.phase !== 'open' || Date.parse(market.predictionClosesAt) <= this.now())
      throw new ApiError(409, 'PREDICTION_CLOSED', 'This prediction is locked.')
    const post = await this.repository.getPost(market.postId)
    if (!post) throw new ApiError(409, 'POST_REMOVED', 'The predicted post is unavailable.')
    if (!market.demo && post.creatorWallet !== market.creatorWallet)
      throw new ApiError(
        409,
        'MARKET_RULE_MISMATCH',
        'The frozen prediction creator does not match this post.',
      )
    if (market.creatorWallet === wallet)
      throw new ApiError(403, 'CREATOR_EXCLUDED', 'Creators cannot predict on their own post.')
    const sgtMint = await this.identity(wallet)
    if (market.creatorSgtMint === sgtMint || market.creatorIdentityHash === seekerIdentityHash(sgtMint))
      throw new ApiError(403, 'CREATOR_EXCLUDED', 'Creators cannot predict on their own post.')
    const stake = units(amount)
    const prior = await this.repository.getPredictionPositionForIdentity(id, sgtMint)
    if (prior) throw new ApiError(409, 'POSITION_EXISTS', 'This Seeker identity already called this market.')
    const active = await this.repository.getActivePredictionIntent(market.postId, sgtMint)
    if (active) {
      const envelope = active.envelope as unknown as PredictionTransactionEnvelope
      const matches =
        active.wallet === wallet &&
        envelope.marketId === market.id &&
        envelope.sgtMint === sgtMint &&
        envelope.side === side &&
        envelope.amount === amount
      if (!matches)
        throw new ApiError(409, 'POSITION_PENDING', 'This Seeker identity already has another pending call.')
      if (active.state !== 'prepared' || active.signature)
        throw new ApiError(409, 'POSITION_PENDING', 'This prediction is already settling.')
      return { ...envelope, intentId: active.id }
    }
    if (stake < units(market.minStake) || stake > units(market.maxStake))
      throw new ApiError(400, 'STAKE_OUT_OF_RANGE', 'Prediction stake is outside this market’s limits.')
    const built = await this.adapter.buildPrediction({
      market,
      owner: wallet,
      sgtMint,
      identityHash: seekerIdentityHash(sgtMint),
      side,
      amount,
      priorPosition: prior,
    })
    if (built.owner !== wallet || built.marketId !== market.id)
      throw new Error('Prediction adapter returned a mismatched transaction.')
    return { ...built, sgtMint, side, amount }
  }

  async buildClaim(id: string, wallet: string) {
    const market = await this.repository.getPredictionMarket(id)
    if (!market) throw new ApiError(404, 'PREDICTION_NOT_FOUND', 'Prediction market not found.')
    if (market.phase !== 'finalized' && market.phase !== 'void')
      throw new ApiError(409, 'CLAIM_LOCKED', 'This prediction has not settled yet.')
    const position = await this.repository.getPredictionPosition(id, wallet)
    if (!position) throw new ApiError(404, 'POSITION_NOT_FOUND', 'No prediction position was found.')
    if (position.claimed) throw new ApiError(409, 'ALREADY_CLAIMED', 'This payout has already been claimed.')
    if (this.claimable(market, position) === '0')
      throw new ApiError(409, 'NOT_CLAIMABLE', 'This position has no claimable Test SKR.')
    return this.adapter.buildClaim({ market, position, owner: wallet })
  }

  async reconcile(intent: TransactionIntent, signature: string) {
    const result = await this.adapter.reconcile({
      signature,
      transaction: intent.envelope as unknown as PredictionTransactionEnvelope,
      kind: intent.kind as 'prediction-stake' | 'prediction-claim',
    })
    if (result.status === 'confirmed') {
      await this.repository.putPredictionMarket(result.market)
      await this.repository.putPredictionPosition(result.position)
    }
    return result
  }

  async resolveDue() {
    const now = new Date(this.now()).toISOString()
    const due = await this.repository.listDuePredictionMarkets(now)
    let resolved = 0
    let failed = 0
    for (const market of due) {
      try {
        // Read chain state before every transition. This makes an ambiguous prior
        // broadcast recoverable without issuing a conflicting second resolution.
        const hydrated = await this.adapter.hydrateForResolution(market)
        const authoritative = hydrated.market
        if (
          authoritative.id !== market.id ||
          authoritative.postId !== market.postId ||
          authoritative.onchainMarketId !== market.onchainMarketId ||
          authoritative.onchainAddress !== market.onchainAddress ||
          authoritative.postHash !== market.postHash ||
          authoritative.rulesHash !== market.rulesHash ||
          authoritative.creatorWallet !== market.creatorWallet ||
          authoritative.creatorSgtMint !== market.creatorSgtMint ||
          authoritative.creatorIdentityHash !== market.creatorIdentityHash ||
          authoritative.metric !== market.metric ||
          authoritative.target !== market.target ||
          authoritative.backingThreshold !== market.backingThreshold ||
          authoritative.predictionClosesAt !== market.predictionClosesAt ||
          authoritative.observationStartsAt !== market.observationStartsAt ||
          authoritative.observationEndsAt !== market.observationEndsAt ||
          authoritative.minParticipantsPerSide !== market.minParticipantsPerSide ||
          authoritative.minStake !== market.minStake ||
          authoritative.maxStake !== market.maxStake ||
          authoritative.quoteDecimals !== market.quoteDecimals ||
          authoritative.policyVersion !== market.policyVersion ||
          authoritative.queryVersion !== market.queryVersion
        )
          throw new Error('Authoritative prediction rules do not match the frozen projection.')
        await this.repository.putPredictionMarket(authoritative)
        for (const position of hydrated.positions) await this.repository.putPredictionPosition(position)
        if (authoritative.phase === 'finalized' || authoritative.phase === 'void') {
          resolved++
          continue
        }
        // A trade built before the frozen observation cutoff may still land with
        // an in-window block time. Reconciliation must make it finalized/failed/
        // expired before canonical evidence can be persisted. Later builds cannot
        // hold an older market hostage.
        if (
          await this.repository.hasUnsettledPredictionTrades(
            authoritative.postId,
            authoritative.observationEndsAt,
          )
        )
          continue
        const persistedEvidence = await this.repository.getPredictionEvidence(authoritative.id)
        if (
          persistedEvidence &&
          authoritative.evidenceHash &&
          persistedEvidence.evidenceHash !== authoritative.evidenceHash
        )
          throw new Error('Onchain evidence does not match the persisted canonical evidence.')
        if (authoritative.phase === 'proposed') {
          if (!persistedEvidence)
            throw new Error('A proposed prediction has no persisted canonical evidence.')
          if (!authoritative.challengeEndsAt || authoritative.challengeEndsAt > now) continue
          if (!this.adapter.finalizeResolution) throw new Error('Prediction finalizer is unavailable.')
          const terminal = await this.adapter.finalizeResolution(authoritative)
          if (terminal.phase !== 'finalized' && terminal.phase !== 'void')
            throw new Error('Prediction finalizer returned a nonterminal market.')
          await this.repository.putPredictionMarket(terminal)
          resolved++
          continue
        }
        // A just-closed OPEN market is now in its observation period. Persist the
        // authoritative phase and wait for the finality grace window.
        if (authoritative.finalityGraceEndsAt > now) continue
        const post = await this.repository.getPost(authoritative.postId)
        const coverageComplete =
          authoritative.evidenceComplete &&
          hydrated.coverageComplete &&
          (this.adapter.coverage ? await this.adapter.coverage(authoritative) : true)
        let events: IndexedEvent[] = []
        if (!persistedEvidence) {
          events = await this.repository.listPredictionEvents(
            authoritative.postId,
            authoritative.observationStartsAt,
            authoritative.observationEndsAt,
          )
          if (this.adapter.hydrateEventTimes) events = await this.adapter.hydrateEventTimes(events)
        }
        const evidence =
          persistedEvidence ??
          buildPredictionEvidence({
            market: { ...authoritative, postRemoved: !post || authoritative.postRemoved },
            positions: hydrated.positions,
            actions: await this.repository.listSocialActions(
              authoritative.postId,
              authoritative.observationEndsAt,
            ),
            events,
            coverageComplete,
          })
        if (!persistedEvidence) await this.repository.putPredictionEvidence(evidence)
        const settled =
          evidence.outcome === 'void'
            ? this.adapter.voidMarket
              ? await this.adapter.voidMarket({ market: authoritative, evidence })
              : (() => {
                  throw new Error('Prediction void resolver is unavailable.')
                })()
            : this.adapter.proposeResolution
              ? await this.adapter.proposeResolution({ market: authoritative, evidence })
              : (() => {
                  throw new Error('Prediction resolver is unavailable.')
                })()
        if (evidence.outcome === 'void' && settled.phase !== 'void')
          throw new Error('Prediction void resolver returned a non-void market.')
        if (evidence.outcome !== 'void' && settled.phase !== 'proposed')
          throw new Error('Prediction resolver returned an unexpected market phase.')
        await this.repository.putPredictionMarket(settled)
        resolved++
      } catch (error) {
        failed++
        console.error('Prediction market resolution failed', {
          marketId: market.id,
          phase: market.phase,
          error:
            error instanceof Error
              ? `${error.name}: ${error.message}`.slice(0, 240)
              : 'Unknown resolution error',
        })
      }
    }
    return { checked: due.length, resolved, failed }
  }
}
