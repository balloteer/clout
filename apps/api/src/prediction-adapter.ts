import {
  PredictionClient,
  type PredictionMarketAccount,
  type PredictionPositionAccount,
  type PredictionReconciliation as ChainReconciliation,
  type PredictionTransactionEnvelope as ChainEnvelope,
} from '@clout/predictions'
import { Keypair } from '@solana/web3.js'
import type {
  IndexedEvent,
  PredictionEvidence,
  PredictionMarket,
  PredictionPosition,
  Repository,
  TransactionIntent,
} from './domain.js'
import {
  seekerIdentityHash,
  type PredictionAdapter,
  type PredictionReconciliation,
  type PredictionTransactionEnvelope,
} from './prediction-service.js'

const ZERO_HASH = '0'.repeat(64)

export function predictionKeypair(encoded: string, name: string) {
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length !== 64 || bytes.toString('base64') !== encoded)
    throw new Error(`${name} must be a canonical base64 Solana keypair.`)
  try {
    return Keypair.fromSecretKey(Uint8Array.from(bytes))
  } finally {
    bytes.fill(0)
  }
}

const isoFromSeconds = (value: string, name: string) => {
  const seconds = BigInt(value)
  const milliseconds = seconds * 1000n
  if (milliseconds < 0n || milliseconds > BigInt(8_640_000_000_000_000))
    throw new Error(`Onchain ${name} is outside the supported date range.`)
  return new Date(Number(milliseconds)).toISOString()
}

const secondsPlus = (seconds: string, delta: number, name: string) => {
  if (!Number.isSafeInteger(delta) || delta < 0) throw new Error(`Onchain ${name} is invalid.`)
  return isoFromSeconds((BigInt(seconds) + BigInt(delta)).toString(), name)
}

const safeNumber = (value: string, name: string) => {
  const parsed = BigInt(value)
  if (parsed < 0n || parsed > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error(`Onchain ${name} exceeds the API integer range.`)
  return Number(parsed)
}

const metric = (value: PredictionMarketAccount['metric']): PredictionMarket['metric'] => {
  if (value === 'uniqueLikers') return 'unique_likers'
  if (value === 'uniqueCommenters') return 'unique_commenters'
  if (value === 'qualifiedBackers') return 'qualified_backers'
  return 'momentum'
}

const outcome = (value: PredictionMarketAccount['outcome']): PredictionMarket['outcome'] =>
  value === 'undecided' ? null : value

function assertFrozenProjection(
  stored: PredictionMarket,
  account: PredictionMarketAccount,
  quoteDecimals: number,
) {
  if (stored.onchainAddress !== account.address)
    throw new Error('Prediction market address does not match its frozen projection.')
  if (
    stored.onchainMarketId !== account.marketId ||
    stored.postHash !== account.postHash ||
    stored.rulesHash !== account.rulesHash ||
    stored.creatorWallet !== account.creatorWallet ||
    stored.creatorIdentityHash !== account.creatorIdentityHash ||
    stored.metric !== metric(account.metric) ||
    String(stored.target) !== account.target ||
    stored.backingThreshold !== account.backingThreshold ||
    stored.predictionClosesAt !== isoFromSeconds(account.predictionClose, 'prediction close') ||
    stored.observationStartsAt !== isoFromSeconds(account.observationStart, 'observation start') ||
    stored.observationEndsAt !== isoFromSeconds(account.observationEnd, 'observation end') ||
    stored.finalityGraceEndsAt !==
      secondsPlus(account.observationEnd, account.finalityGraceSeconds, 'finality grace') ||
    stored.minStake !== account.stakeMin ||
    stored.maxStake !== account.stakeCap ||
    stored.minParticipantsPerSide !== account.minParticipantsPerSide ||
    stored.quoteDecimals !== quoteDecimals
  )
    throw new Error('Onchain prediction rules do not match the frozen API projection.')
}

function projectMarket(
  stored: PredictionMarket,
  account: PredictionMarketAccount,
  quoteDecimals: number,
  now = Date.now(),
): PredictionMarket {
  assertFrozenProjection(stored, account, quoteDecimals)
  const predictionClose = Date.parse(stored.predictionClosesAt)
  const phase: PredictionMarket['phase'] =
    account.state === 'open' ? (now < predictionClose ? 'open' : 'observing') : account.state
  const challengeEndsAt =
    account.state === 'proposed'
      ? secondsPlus(account.proposedAt, account.challengeDelaySeconds, 'challenge end')
      : stored.challengeEndsAt
  return {
    ...stored,
    phase,
    challengeEndsAt,
    yesStake: account.totalYes,
    noStake: account.totalNo,
    participantCount: account.participantsYes + account.participantsNo,
    yesParticipants: account.participantsYes,
    noParticipants: account.participantsNo,
    outcome: outcome(account.outcome),
    observedValue:
      account.state === 'open' || account.state === 'void'
        ? stored.observedValue
        : safeNumber(account.proposedValue, 'observed value'),
    evidenceHash: account.evidenceHash === ZERO_HASH ? null : account.evidenceHash,
  }
}

function projectPosition(
  market: PredictionMarket,
  sgtMint: string,
  account: PredictionPositionAccount,
): PredictionPosition {
  const expectedIdentity = seekerIdentityHash(sgtMint)
  if (account.market !== market.onchainAddress || account.identityHash !== expectedIdentity)
    throw new Error('Onchain prediction position does not match its Seeker identity.')
  return {
    marketId: market.id,
    wallet: account.owner,
    sgtMint,
    side: account.side,
    stake: account.stake,
    entryYesBps: account.entryYesBps,
    claimable: '0',
    claimed: account.claimed,
  }
}

function withIntent(
  envelope: ChainEnvelope,
  market: PredictionMarket,
  sgtMint: string,
  extra?: Pick<PredictionTransactionEnvelope, 'side' | 'amount'>,
): PredictionTransactionEnvelope {
  return { ...envelope, marketId: market.id, sgtMint, ...extra }
}

function passthrough(
  result: Exclude<ChainReconciliation, { status: 'confirmed' }>,
): PredictionReconciliation {
  return result
}

export class SolanaPredictionAdapter implements PredictionAdapter {
  private readonly blockTimeCache = new Map<number, Promise<number | null>>()

  constructor(
    readonly client: PredictionClient,
    private readonly repository: Repository,
    private readonly gatekeeper: Keypair,
    private readonly resolver: Keypair,
    private readonly quoteDecimals: number,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isInteger(quoteDecimals) || quoteDecimals < 0 || quoteDecimals > 9)
      throw new Error('Prediction quote decimals are invalid.')
  }

  private address(market: PredictionMarket) {
    if (!market.onchainAddress) throw new Error('Prediction market has no onchain address.')
    return market.onchainAddress
  }

  private blockTime(slot: number) {
    const cached = this.blockTimeCache.get(slot)
    if (cached) return cached
    const lookup = this.client.connection
      .getBlockTime(slot)
      .then((value) => (value === null || !Number.isSafeInteger(value) || value < 0 ? null : value))
      .catch(() => null)
    this.blockTimeCache.set(slot, lookup)
    if (this.blockTimeCache.size > 2_048) {
      const oldest = this.blockTimeCache.keys().next().value
      if (oldest !== undefined) this.blockTimeCache.delete(oldest)
    }
    return lookup
  }

  async hydrateEventTimes(events: IndexedEvent[]) {
    const missingSlots = [
      ...new Set(
        events
          .filter((event) => !event.observedAt && Number.isSafeInteger(event.slot) && event.slot >= 0)
          .map((event) => event.slot),
      ),
    ].sort((a, b) => a - b)
    const resolved = new Map<number, number | null>()
    for (let index = 0; index < missingSlots.length; index += 8) {
      const page = missingSlots.slice(index, index + 8)
      const values = await Promise.all(page.map((slot) => this.blockTime(slot)))
      page.forEach((slot, offset) => resolved.set(slot, values[offset]))
    }
    return events.map((event) => {
      if (event.observedAt) return event
      const seconds = resolved.get(event.slot)
      return seconds === undefined || seconds === null
        ? event
        : { ...event, observedAt: new Date(seconds * 1_000).toISOString() }
    })
  }

  private async authoritative(market: PredictionMarket, commitment: 'confirmed' | 'finalized' = 'finalized') {
    return projectMarket(
      market,
      await this.client.readMarket(this.address(market), commitment),
      this.quoteDecimals,
      this.now(),
    )
  }

  async buildPrediction(input: Parameters<PredictionAdapter['buildPrediction']>[0]) {
    const envelope = await this.client.buildPlacePrediction({
      predictor: input.owner,
      gatekeeperSigner: this.gatekeeper,
      market: this.address(input.market),
      identityHash: input.identityHash,
      side: input.side,
      amount: input.amount,
    })
    return withIntent(envelope, input.market, input.sgtMint, {
      side: input.side,
      amount: input.amount,
    })
  }

  async buildClaim(input: Parameters<PredictionAdapter['buildClaim']>[0]) {
    const envelope = await this.client.buildClaim({
      owner: input.owner,
      gatekeeperSigner: this.gatekeeper,
      market: this.address(input.market),
      identityHash: seekerIdentityHash(input.position.sgtMint),
    })
    return withIntent(envelope, input.market, input.position.sgtMint)
  }

  async reconcile(input: Parameters<PredictionAdapter['reconcile']>[0]): Promise<PredictionReconciliation> {
    const chain = await this.client.reconcile({
      signature: input.signature,
      transaction: input.transaction,
    })
    if (chain.status !== 'confirmed') return passthrough(chain)
    const stored = await this.repository.getPredictionMarket(input.transaction.marketId)
    if (!stored) throw new Error('Prediction intent references a missing market.')
    const identityHash = seekerIdentityHash(input.transaction.sgtMint)
    const [marketAccount, positionAccount] = await Promise.all([
      this.client.readMarket(this.address(stored), 'confirmed'),
      this.client.readPosition({
        market: this.address(stored),
        identityHash,
        commitment: 'confirmed',
      }),
    ])
    if (!positionAccount) throw new Error('Confirmed prediction transaction has no position account.')
    const market = projectMarket(stored, marketAccount, this.quoteDecimals, this.now())
    const position = projectPosition(market, input.transaction.sgtMint, positionAccount)
    const skrDelta = BigInt(chain.tokenDeltas[this.client.skrMint.toBase58()] ?? '0')
    if (input.kind === 'prediction-stake') {
      if (!input.transaction.amount || skrDelta !== -BigInt(input.transaction.amount))
        throw new Error('Confirmed prediction stake has an unexpected Test SKR delta.')
    } else if (!position.claimed || skrDelta <= 0n) {
      throw new Error('Confirmed prediction claim has an unexpected Test SKR delta.')
    }
    return { status: 'confirmed', signature: input.signature, slot: chain.slot, market, position }
  }

  async hydrateForResolution(market: PredictionMarket) {
    const [account, chainPositions, storedPositions] = await Promise.all([
      this.client.readMarket(this.address(market), 'finalized'),
      this.client.listPositionsByMarket(this.address(market), 'finalized'),
      this.repository.listPredictionPositions(market.id),
    ])
    const buildIntents: TransactionIntent[] = []
    let afterId = '00000000-0000-0000-0000-000000000000'
    while (true) {
      const page = await this.repository.listPredictionStakeIntents(market.postId, market.id, afterId, 500)
      if (!page.length) break
      for (const intent of page) {
        if (intent.id <= afterId) throw new Error('Prediction intent recovery returned a non-monotonic page.')
        buildIntents.push(intent)
        afterId = intent.id
      }
      if (page.length < 500) break
    }
    const authoritative = projectMarket(market, account, this.quoteDecimals, this.now())
    const storedByHash = new Map(
      storedPositions.map((position) => [seekerIdentityHash(position.sgtMint), position]),
    )
    const intentsByHash = new Map<string, PredictionTransactionEnvelope[]>()
    // A landed position may legitimately be absent from the projection when the
    // wallet broadcasts the gatekeeper-signed transaction but never calls the
    // signature-registration endpoint. Immutable build intents are the bounded
    // recovery source for that case, so a raw chain/DB count mismatch is not by
    // itself a coverage failure.
    let coverageComplete = true
    for (const intent of buildIntents) {
      const envelope = intent.envelope as unknown as PredictionTransactionEnvelope
      if (
        intent.kind !== 'prediction-stake' ||
        intent.postId !== market.postId ||
        intent.wallet !== envelope.owner ||
        envelope.marketId !== market.id ||
        envelope.cluster !== 'devnet' ||
        typeof envelope.sgtMint !== 'string' ||
        !envelope.sgtMint ||
        (envelope.side !== 'yes' && envelope.side !== 'no') ||
        typeof envelope.amount !== 'string' ||
        !/^\d+$/.test(envelope.amount) ||
        BigInt(envelope.amount) <= 0n ||
        typeof envelope.transactionBase64 !== 'string' ||
        !envelope.transactionBase64 ||
        typeof envelope.messageBase64 !== 'string' ||
        !envelope.messageBase64 ||
        typeof envelope.blockhash !== 'string' ||
        !envelope.blockhash ||
        !Number.isSafeInteger(envelope.lastValidBlockHeight) ||
        envelope.lastValidBlockHeight < 0
      ) {
        coverageComplete = false
        continue
      }
      const identityHash = seekerIdentityHash(envelope.sgtMint)
      const candidates = intentsByHash.get(identityHash) ?? []
      candidates.push(envelope)
      intentsByHash.set(identityHash, candidates)
    }
    const positions: PredictionPosition[] = []
    for (const chainPosition of chainPositions) {
      const stored = storedByHash.get(chainPosition.identityHash)
      if (!stored) {
        const matching = (intentsByHash.get(chainPosition.identityHash) ?? []).filter(
          (envelope) =>
            envelope.owner === chainPosition.owner &&
            envelope.side === chainPosition.side &&
            envelope.amount === chainPosition.stake,
        )
        const recoveredMints = new Set(matching.map((envelope) => envelope.sgtMint))
        if (!matching.length || recoveredMints.size !== 1) {
          coverageComplete = false
          continue
        }
        positions.push(projectPosition(authoritative, matching[0].sgtMint, chainPosition))
        continue
      }
      const projected = projectPosition(authoritative, stored.sgtMint, chainPosition)
      if (
        projected.wallet !== stored.wallet ||
        projected.side !== stored.side ||
        projected.stake !== stored.stake
      )
        coverageComplete = false
      positions.push(projected)
      storedByHash.delete(chainPosition.identityHash)
    }
    if (storedByHash.size) coverageComplete = false
    const yesStake = positions
      .filter((position) => position.side === 'yes')
      .reduce((sum, position) => sum + BigInt(position.stake), 0n)
    const noStake = positions
      .filter((position) => position.side === 'no')
      .reduce((sum, position) => sum + BigInt(position.stake), 0n)
    if (
      yesStake.toString() !== authoritative.yesStake ||
      noStake.toString() !== authoritative.noStake ||
      positions.filter((position) => position.side === 'yes').length !== authoritative.yesParticipants ||
      positions.filter((position) => position.side === 'no').length !== authoritative.noParticipants
    )
      coverageComplete = false
    return { market: authoritative, positions, coverageComplete }
  }

  async coverage(market: PredictionMarket) {
    await this.client.readMarket(this.address(market), 'finalized')
    return true
  }

  private async afterAmbiguous(
    market: PredictionMarket,
    expected: 'proposed' | 'void' | 'finalized',
    evidence?: Pick<PredictionEvidence, 'evidenceHash' | 'observedValue' | 'outcome'>,
  ) {
    const authoritative = await this.authoritative(market)
    if (
      authoritative.phase === expected &&
      (!evidence ||
        (authoritative.evidenceHash === evidence.evidenceHash &&
          authoritative.observedValue === evidence.observedValue &&
          authoritative.outcome === evidence.outcome))
    )
      return authoritative
    throw new Error(`Prediction settlement did not reach ${expected}.`)
  }

  async proposeResolution(input: { market: PredictionMarket; evidence: PredictionEvidence }) {
    const current = await this.authoritative(input.market)
    if (current.phase === 'proposed') {
      if (
        current.evidenceHash !== input.evidence.evidenceHash ||
        current.observedValue !== input.evidence.observedValue ||
        current.outcome !== input.evidence.outcome
      )
        throw new Error('Onchain proposal does not match the persisted resolution evidence.')
      return current
    }
    if (current.phase !== 'observing') throw new Error('Prediction market is not ready to propose.')
    try {
      const envelope = await this.client.buildProposeResolution({
        resolverSigner: this.resolver,
        market: this.address(input.market),
        observedValue: String(input.evidence.observedValue),
        evidenceHash: input.evidence.evidenceHash,
      })
      await this.client.sendAndConfirm(envelope, [this.resolver])
    } catch {
      return this.afterAmbiguous(input.market, 'proposed', input.evidence)
    }
    return this.afterAmbiguous(input.market, 'proposed', input.evidence)
  }

  async voidMarket(input: { market: PredictionMarket; evidence: PredictionEvidence }) {
    const current = await this.authoritative(input.market)
    if (current.phase === 'void') {
      if (current.evidenceHash !== input.evidence.evidenceHash)
        throw new Error('Onchain void uses another evidence hash.')
      return current
    }
    if (current.phase === 'finalized') throw new Error('Finalized prediction cannot be voided.')
    try {
      const envelope = await this.client.buildVoidMarket({
        authoritySigner: this.resolver,
        market: this.address(input.market),
        evidenceHash: input.evidence.evidenceHash,
      })
      await this.client.sendAndConfirm(envelope, [this.resolver])
    } catch {
      const terminal = await this.afterAmbiguous(input.market, 'void')
      if (terminal.evidenceHash !== input.evidence.evidenceHash)
        throw new Error('Onchain void uses another evidence hash.')
      return terminal
    }
    const terminal = await this.afterAmbiguous(input.market, 'void')
    if (terminal.evidenceHash !== input.evidence.evidenceHash)
      throw new Error('Onchain void uses another evidence hash.')
    return terminal
  }

  async finalizeResolution(market: PredictionMarket) {
    const current = await this.authoritative(market)
    const assertTerminal = (terminal: PredictionMarket) => {
      if (
        terminal.evidenceHash !== market.evidenceHash ||
        terminal.observedValue !== market.observedValue ||
        terminal.outcome !== market.outcome
      )
        throw new Error('Finalized prediction does not match the persisted resolution evidence.')
      return terminal
    }
    if (current.phase === 'finalized') return assertTerminal(current)
    if (current.phase === 'void') return current
    if (current.phase !== 'proposed') throw new Error('Prediction market is not ready to finalize.')
    try {
      const envelope = await this.client.buildFinalizeResolution({
        payer: this.resolver.publicKey.toBase58(),
        market: this.address(market),
      })
      await this.client.sendAndConfirm(envelope, [this.resolver])
    } catch {
      const terminal = await this.authoritative(market)
      if (terminal.phase === 'finalized') return assertTerminal(terminal)
      if (terminal.phase === 'void') return terminal
      throw new Error('Prediction finalization did not reach a terminal state.')
    }
    const terminal = await this.authoritative(market)
    if (terminal.phase !== 'finalized' && terminal.phase !== 'void')
      throw new Error('Prediction finalization did not reach a terminal state.')
    return terminal.phase === 'finalized' ? assertTerminal(terminal) : terminal
  }
}
