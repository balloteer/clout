import { createHash } from 'node:crypto'
import { demoWalletLabel, isDemoActivityEvent } from './demo-activity.js'
import type {
  IndexedEvent,
  PredictionEvidence,
  PredictionMarket,
  PredictionPosition,
  SocialAction,
} from './domain.js'

export interface PredictionEvidenceInput {
  market: PredictionMarket
  positions: PredictionPosition[]
  actions: SocialAction[]
  events: IndexedEvent[]
  coverageComplete: boolean
}

const canonicalize = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalize(entry)}`)
    .join(',')}}`
}

const inside = (value: string, market: PredictionMarket) =>
  value >= market.observationStartsAt && value < market.observationEndsAt
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function buildPredictionEvidence(input: PredictionEvidenceInput): PredictionEvidence {
  const { market } = input
  const predictorMints = new Set(input.positions.map((position) => position.sgtMint))
  const excludedMints = new Set(predictorMints)
  if (market.creatorSgtMint) excludedMints.add(market.creatorSgtMint)
  const excludedIdentities = new Set<string>()
  const eligibleIdentities = new Set<string>()
  const eligible = (wallet: string, sgtMint: string | null | undefined) => {
    const identity = sgtMint ?? `wallet:${wallet}`
    if (
      !sgtMint ||
      wallet === market.creatorWallet ||
      !!demoWalletLabel(wallet) ||
      excludedMints.has(sgtMint)
    ) {
      excludedIdentities.add(identity)
      return false
    }
    eligibleIdentities.add(sgtMint)
    return true
  }

  const latestReaction = new Map<string, SocialAction>()
  const likedDuringWindow = new Set<string>()
  const commenters = new Set<string>()
  const orderedActions = input.actions.every((action) => /^\d+$/.test(action.sequence))
  const actions = [...input.actions].sort((a, b) => {
    const time = compare(a.createdAt, b.createdAt)
    if (time) return time
    if (!/^\d+$/.test(a.sequence) || !/^\d+$/.test(b.sequence)) return 0
    const left = BigInt(a.sequence)
    const right = BigInt(b.sequence)
    return left < right ? -1 : left > right ? 1 : 0
  })
  const verificationCoverageComplete = !actions.some(
    (action) => inside(action.createdAt, market) && action.verification === 'unavailable',
  )
  const eventCoverageComplete = !input.events.some(
    (event) =>
      !event.observedAt ||
      (inside(event.observedAt, market) &&
        (event.finality !== 'finalized' || event.identityVerification === 'unavailable')),
  )
  for (const action of actions) {
    const identityEligible = eligible(action.wallet, action.sgtMint)
    const policyMatches = action.policyVersion === market.policyVersion
    if (!policyMatches) excludedIdentities.add(action.sgtMint ?? `wallet:${action.wallet}`)
    if (action.kind === 'like' || action.kind === 'unlike') {
      if (identityEligible) latestReaction.set(action.sgtMint!, action)
      if (identityEligible && policyMatches && action.kind === 'like' && inside(action.createdAt, market))
        likedDuringWindow.add(action.sgtMint!)
    } else if (
      identityEligible &&
      policyMatches &&
      inside(action.createdAt, market) &&
      (action.bodyLength ?? 0) >= 8
    ) {
      commenters.add(action.sgtMint!)
    }
  }
  const likers = new Set([...likedDuringWindow].filter((mint) => latestReaction.get(mint)?.kind === 'like'))

  const backing = new Map<string, bigint>()
  const backingEvents: PredictionEvidence['finalizedBackingEvents'] = []
  for (const event of input.events) {
    if (
      event.finality !== 'finalized' ||
      !event.observedAt ||
      !inside(event.observedAt, market) ||
      isDemoActivityEvent(event) ||
      !eligible(event.wallet, event.sgtMint)
    )
      continue
    const amount = BigInt(event.quoteAmount)
    backing.set(
      event.sgtMint!,
      (backing.get(event.sgtMint!) ?? 0n) + (event.kind === 'buy' ? amount : -amount),
    )
    backingEvents.push({
      signature: event.signature,
      instructionPath: event.instructionPath,
      slot: event.slot,
    })
  }
  backingEvents.sort(
    (a, b) =>
      a.slot - b.slot || compare(a.signature, b.signature) || compare(a.instructionPath, b.instructionPath),
  )
  const threshold = BigInt(market.backingThreshold)
  const backers = new Set([...backing].filter(([, amount]) => amount >= threshold).map(([mint]) => mint))
  const momentum = likers.size + 3 * commenters.size + 8 * backers.size
  const observedValue =
    market.metric === 'momentum'
      ? momentum
      : market.metric === 'unique_likers'
        ? likers.size
        : market.metric === 'unique_commenters'
          ? commenters.size
          : backers.size

  const voidReasons: string[] = []
  if (BigInt(market.yesStake) === 0n) voidReasons.push('EMPTY_YES_POOL')
  if (BigInt(market.noStake) === 0n) voidReasons.push('EMPTY_NO_POOL')
  const projectedYesParticipants = new Set(
    input.positions.filter((position) => position.side === 'yes').map((position) => position.sgtMint),
  ).size
  const projectedNoParticipants = new Set(
    input.positions.filter((position) => position.side === 'no').map((position) => position.sgtMint),
  ).size
  const yesParticipants = market.yesParticipants
  const noParticipants = market.noParticipants
  if (yesParticipants < market.minParticipantsPerSide || noParticipants < market.minParticipantsPerSide)
    voidReasons.push('INSUFFICIENT_PARTICIPATION')
  if (!input.coverageComplete || !verificationCoverageComplete || !eventCoverageComplete)
    voidReasons.push('INCOMPLETE_DATA_COVERAGE')
  if (!orderedActions) voidReasons.push('INVALID_ACTION_ORDER')
  if (!market.creatorSgtMint || !market.creatorIdentityHash) voidReasons.push('MISSING_CREATOR_IDENTITY')
  if (projectedYesParticipants !== yesParticipants || projectedNoParticipants !== noParticipants)
    voidReasons.push('INCOMPLETE_POSITION_PROJECTION')
  if (market.postRemoved) voidReasons.push('POST_REMOVED')
  if (
    !Number.isSafeInteger(market.target) ||
    market.target < 1 ||
    !/^\d+$/.test(market.backingThreshold) ||
    threshold < 0n ||
    market.observationStartsAt >= market.observationEndsAt
  )
    voidReasons.push('INVALID_FROZEN_RULES')
  voidReasons.sort()
  const outcome: 'void' | 'yes' | 'no' = voidReasons.length
    ? 'void'
    : observedValue >= market.target
      ? 'yes'
      : 'no'
  const document = {
    backingThreshold: market.backingThreshold,
    baselineValue: 0 as const,
    coverageComplete:
      input.coverageComplete && verificationCoverageComplete && eventCoverageComplete && orderedActions,
    creatorWallet: market.creatorWallet,
    creatorSgtMint: market.creatorSgtMint,
    creatorIdentityHash: market.creatorIdentityHash,
    eligibleIdentityCount: eligibleIdentities.size,
    excludedIdentityCount: excludedIdentities.size,
    finalizedBackingEvents: backingEvents,
    marketId: market.id,
    onchainMarketId: market.onchainMarketId,
    onchainAddress: market.onchainAddress,
    metric: market.metric,
    observationEndsAt: market.observationEndsAt,
    observationStartsAt: market.observationStartsAt,
    observedValue,
    outcome,
    yesParticipants,
    noParticipants,
    minParticipantsPerSide: market.minParticipantsPerSide,
    policyVersion: market.policyVersion,
    postId: market.postId,
    postHash: market.postHash,
    rulesHash: market.rulesHash,
    quoteDecimals: market.quoteDecimals,
    qualifiedBackers: backers.size,
    queryVersion: market.queryVersion,
    target: market.target,
    uniqueCommenters: commenters.size,
    uniqueLikers: likers.size,
    voidReasons,
  }
  const canonicalJson = canonicalize(document)
  const evidenceHash = createHash('sha256').update(canonicalJson).digest('hex')
  return { ...document, evidenceHash, canonicalJson }
}
