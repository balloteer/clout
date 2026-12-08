import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { PublicKey } from '@solana/web3.js'
import {
  deriveMarket,
  derivePosition,
  type PredictionClient,
  type PredictionMarketAccount,
  type PredictionPositionAccount,
} from '@clout/predictions'
import {
  judgeDemoCaller,
  calibratePredictionTarget,
  predictionFeedPostIds,
  predictionIdentityHash,
  sourcePostPublisher,
  sourcePublisherWalletIdentity,
} from '../../../packages/predictions/scripts/bootstrap-plan.js'
import type { Post, PredictionMarket, PredictionPosition, Repository } from './domain.js'

const POST_IDS = predictionFeedPostIds
const HASH = /^[0-9a-f]{64}$/
const UINT = /^(0|[1-9]\d*)$/
const ROOT_KEYS = [
  'cluster',
  'generatedAt',
  'markets',
  'positions',
  'programId',
  'skrMint',
  'version',
] as const
const MARKET_KEYS = [
  'backingThreshold',
  'challengeEndsAt',
  'creatorIdentityHash',
  'creatorSgtMint',
  'creatorWallet',
  'demo',
  'demoCaller',
  'evidenceComplete',
  'evidenceHash',
  'finalityGraceEndsAt',
  'id',
  'maxStake',
  'metric',
  'minParticipantsPerSide',
  'minStake',
  'noParticipants',
  'noStake',
  'observedValue',
  'onchainAddress',
  'onchainMarketId',
  'outcome',
  'participantCount',
  'phase',
  'policyVersion',
  'postHash',
  'postId',
  'postRemoved',
  'predictionClosesAt',
  'queryVersion',
  'quoteDecimals',
  'rulesHash',
  'rules',
  'sourcePostPublisher',
  'target',
  'title',
  'yesParticipants',
  'yesStake',
  'observationEndsAt',
  'observationStartsAt',
] as const
const POSITION_KEYS = [
  'claimable',
  'claimed',
  'demo',
  'entryYesBps',
  'marketId',
  'sgtMint',
  'side',
  'stake',
  'wallet',
] as const

export type DemoProjectionMarket = PredictionMarket & {
  demoCaller: typeof judgeDemoCaller
  sourcePostPublisher: typeof sourcePostPublisher
  rules: NonNullable<PredictionMarket['rules']>
}
export type DemoProjectionPosition = PredictionPosition & { demo: true }
export type PredictionProjection = {
  version: 1
  cluster: 'devnet'
  programId: string
  skrMint: string
  generatedAt: string
  markets: DemoProjectionMarket[]
  positions: DemoProjectionPosition[]
}

type ProjectionRepository = Pick<
  Repository,
  | 'getPost'
  | 'putPredictionMarket'
  | 'getPredictionMarket'
  | 'putPredictionPosition'
  | 'getPredictionPositionForIdentity'
>
type ProjectionClient = Pick<
  PredictionClient,
  'programId' | 'skrMint' | 'readSkrMintDecimals' | 'readMarket' | 'readPosition' | 'listPositionsByMarket'
>

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${name} must be an object.`)
  return value as Record<string, unknown>
}
function exactKeys(value: Record<string, unknown>, expected: readonly string[], name: string) {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  if (!isDeepStrictEqual(actual, wanted)) throw new Error(`${name} has unexpected or missing fields.`)
}
function string(value: unknown, name: string) {
  if (typeof value !== 'string' || !value) throw new Error(`${name} must be a nonempty string.`)
  return value
}
function integer(value: unknown, name: string) {
  if (!Number.isSafeInteger(value)) throw new Error(`${name} must be a safe integer.`)
  return value as number
}
function bool(value: unknown, name: string) {
  if (typeof value !== 'boolean') throw new Error(`${name} must be boolean.`)
  return value
}
function uint(value: unknown, name: string) {
  const parsed = string(value, name)
  if (!UINT.test(parsed) || BigInt(parsed) > 18_446_744_073_709_551_615n)
    throw new Error(`${name} must be a canonical u64 string.`)
  return parsed
}
function address(value: unknown, name: string) {
  const parsed = string(value, name)
  try {
    if (new PublicKey(parsed).toBase58() !== parsed) throw new Error()
  } catch {
    throw new Error(`${name} must be a canonical Solana address.`)
  }
  return parsed
}
function iso(value: unknown, name: string) {
  const parsed = string(value, name)
  if (!Number.isFinite(Date.parse(parsed)) || new Date(parsed).toISOString() !== parsed)
    throw new Error(`${name} must be canonical ISO time.`)
  return parsed
}
function exactMetadata(value: unknown, expected: Record<string, string>, name: string) {
  const parsed = record(value, name)
  if (!isDeepStrictEqual(parsed, expected)) throw new Error(`${name} does not match reviewed demo metadata.`)
  return parsed
}

const RULE_KEYS = [
  'backingThreshold',
  'challengeDelaySeconds',
  'finalityGraceSeconds',
  'metric',
  'minParticipantsPerSide',
  'observationEnd',
  'observationStart',
  'policyVersion',
  'predictionClose',
  'queryVersion',
  'stakeCap',
  'stakeMin',
  'target',
  'targetCalibration',
  'version',
] as const
const CALIBRATION_KEYS = [
  'baseline',
  'deterministicOffsetBps',
  'expectedValue',
  'lowerBound',
  'metric',
  'projectedEligibleAudience',
  'source',
  'target',
  'upperBound',
  'version',
] as const
const BASELINE_KEYS = [
  'eligibleAudience',
  'qualifiedBackers',
  'uniqueCommenters',
  'uniqueLikers',
  'windowSeconds',
] as const

function parseRules(item: Record<string, unknown>, marketName: string) {
  const rules = record(item.rules, `${marketName}.rules`)
  exactKeys(rules, RULE_KEYS, `${marketName}.rules`)
  const calibration = record(rules.targetCalibration, `${marketName}.rules.targetCalibration`)
  exactKeys(calibration, CALIBRATION_KEYS, `${marketName}.rules.targetCalibration`)
  const baseline = record(calibration.baseline, `${marketName}.rules.targetCalibration.baseline`)
  exactKeys(baseline, BASELINE_KEYS, `${marketName}.rules.targetCalibration.baseline`)
  const metric = string(rules.metric, `${marketName}.rules.metric`)
  if (!['momentum', 'uniqueLikers', 'uniqueCommenters', 'qualifiedBackers'].includes(metric))
    throw new Error(`${marketName}.rules.metric is invalid.`)
  const postId = string(item.postId, `${marketName}.postId`)
  const observationStart = integer(rules.observationStart, `${marketName}.rules.observationStart`)
  const observationEnd = integer(rules.observationEnd, `${marketName}.rules.observationEnd`)
  const source = string(calibration.source, `${marketName}.rules.targetCalibration.source`)
  const expectedCalibration = calibratePredictionTarget({
    postId,
    metric: metric as NonNullable<PredictionMarket['rules']>['metric'],
    observationSeconds: observationEnd - observationStart,
    baseline: {
      source,
      windowSeconds: integer(
        baseline.windowSeconds,
        `${marketName}.rules.targetCalibration.baseline.windowSeconds`,
      ),
      eligibleAudience: integer(
        baseline.eligibleAudience,
        `${marketName}.rules.targetCalibration.baseline.eligibleAudience`,
      ),
      uniqueLikers: integer(
        baseline.uniqueLikers,
        `${marketName}.rules.targetCalibration.baseline.uniqueLikers`,
      ),
      uniqueCommenters: integer(
        baseline.uniqueCommenters,
        `${marketName}.rules.targetCalibration.baseline.uniqueCommenters`,
      ),
      qualifiedBackers: integer(
        baseline.qualifiedBackers,
        `${marketName}.rules.targetCalibration.baseline.qualifiedBackers`,
      ),
    },
  })
  if (!isDeepStrictEqual(calibration, expectedCalibration))
    throw new Error(`${marketName}.rules.targetCalibration is not reproducible.`)
  const hash = createHash('sha256').update(JSON.stringify(rules)).digest('hex')
  if (hash !== item.rulesHash) throw new Error(`${marketName}.rules does not match rulesHash.`)
  const quoteDecimals = integer(item.quoteDecimals, `${marketName}.quoteDecimals`)
  const scale = 10n ** BigInt(quoteDecimals)
  const snakeMetric = metric.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
  const expected = {
    metric: item.metric,
    target: item.target,
    backingThreshold: item.backingThreshold,
    predictionClosesAt: item.predictionClosesAt,
    observationStartsAt: item.observationStartsAt,
    observationEndsAt: item.observationEndsAt,
    finalityGraceEndsAt: item.finalityGraceEndsAt,
    minParticipantsPerSide: item.minParticipantsPerSide,
    minStake: item.minStake,
    maxStake: item.maxStake,
    policyVersion: item.policyVersion,
    queryVersion: item.queryVersion,
  }
  const actual = {
    metric: snakeMetric,
    target: integer(rules.target, `${marketName}.rules.target`),
    backingThreshold: (
      BigInt(integer(rules.backingThreshold, `${marketName}.rules.backingThreshold`)) * scale
    ).toString(),
    predictionClosesAt: secondsIso(integer(rules.predictionClose, `${marketName}.rules.predictionClose`)),
    observationStartsAt: secondsIso(observationStart),
    observationEndsAt: secondsIso(observationEnd),
    finalityGraceEndsAt: secondsIso(
      observationEnd + integer(rules.finalityGraceSeconds, `${marketName}.rules.finalityGraceSeconds`),
    ),
    minParticipantsPerSide: integer(
      rules.minParticipantsPerSide,
      `${marketName}.rules.minParticipantsPerSide`,
    ),
    minStake: uint(rules.stakeMin, `${marketName}.rules.stakeMin`),
    maxStake: uint(rules.stakeCap, `${marketName}.rules.stakeCap`),
    policyVersion: integer(rules.policyVersion, `${marketName}.rules.policyVersion`),
    queryVersion: string(rules.queryVersion, `${marketName}.rules.queryVersion`),
  }
  if (rules.version !== 1 || !isDeepStrictEqual(actual, expected))
    throw new Error(`${marketName}.rules does not match projected market fields.`)
  return rules as unknown as NonNullable<PredictionMarket['rules']>
}

function parseMarket(value: unknown, index: number): DemoProjectionMarket {
  const item = record(value, `markets[${index}]`)
  exactKeys(item, MARKET_KEYS, `markets[${index}]`)
  const postId = string(item.postId, `markets[${index}].postId`)
  if (postId !== POST_IDS[index]) throw new Error(`markets[${index}] is not the reviewed post.`)
  const onchainMarketId = uint(item.onchainMarketId, `markets[${index}].onchainMarketId`)
  const onchainAddress = address(item.onchainAddress, `markets[${index}].onchainAddress`)
  const postHash = string(item.postHash, `markets[${index}].postHash`)
  const rulesHash = string(item.rulesHash, `markets[${index}].rulesHash`)
  if (!HASH.test(postHash) || !HASH.test(rulesHash)) throw new Error(`markets[${index}] has an invalid hash.`)
  parseRules(item, `markets[${index}]`)
  const quoteDecimals = integer(item.quoteDecimals, `markets[${index}].quoteDecimals`)
  if (quoteDecimals < 0 || quoteDecimals > 9) throw new Error(`markets[${index}] has unsupported decimals.`)
  const metric = string(item.metric, `markets[${index}].metric`)
  if (!['momentum', 'unique_likers', 'unique_commenters', 'qualified_backers'].includes(metric))
    throw new Error(`markets[${index}] has an invalid metric.`)
  const predictionClosesAt = iso(item.predictionClosesAt, `markets[${index}].predictionClosesAt`)
  const observationStartsAt = iso(item.observationStartsAt, `markets[${index}].observationStartsAt`)
  const observationEndsAt = iso(item.observationEndsAt, `markets[${index}].observationEndsAt`)
  const finalityGraceEndsAt = iso(item.finalityGraceEndsAt, `markets[${index}].finalityGraceEndsAt`)
  if (!(
    predictionClosesAt <= observationStartsAt &&
    observationStartsAt < observationEndsAt &&
    observationEndsAt < finalityGraceEndsAt
  ))
    throw new Error(`markets[${index}] has invalid windows.`)
  if (
    item.id !== `prediction-${postId}` ||
    item.creatorWallet !== sourcePostPublisher.wallet ||
    item.creatorSgtMint !== sourcePublisherWalletIdentity ||
    item.creatorIdentityHash !== predictionIdentityHash(sourcePublisherWalletIdentity) ||
    item.phase !== 'open' ||
    item.demo !== true ||
    item.outcome !== null ||
    item.observedValue !== null ||
    item.evidenceHash !== null ||
    item.evidenceComplete !== true ||
    item.postRemoved !== false ||
    item.policyVersion !== 1 ||
    item.queryVersion !== 'clout-prediction-v1' ||
    item.challengeEndsAt !== null
  )
    throw new Error(`markets[${index}] has invalid immutable demo metadata.`)
  exactMetadata(item.demoCaller, judgeDemoCaller, `markets[${index}].demoCaller`)
  exactMetadata(item.sourcePostPublisher, sourcePostPublisher, `markets[${index}].sourcePostPublisher`)
  const participantCount = integer(item.participantCount, `markets[${index}].participantCount`)
  const yesParticipants = integer(item.yesParticipants, `markets[${index}].yesParticipants`)
  const noParticipants = integer(item.noParticipants, `markets[${index}].noParticipants`)
  if (participantCount !== yesParticipants + noParticipants)
    throw new Error(`markets[${index}] participant count does not add up.`)
  for (const [name, candidate] of Object.entries({
    backingThreshold: item.backingThreshold,
    yesStake: item.yesStake,
    noStake: item.noStake,
    minStake: item.minStake,
    maxStake: item.maxStake,
  }))
    uint(candidate, `markets[${index}].${name}`)
  for (const [name, candidate] of Object.entries({
    target: item.target,
    minParticipantsPerSide: item.minParticipantsPerSide,
    participantCount,
    yesParticipants,
    noParticipants,
  })) {
    if (integer(candidate, `markets[${index}].${name}`) < 0)
      throw new Error(`markets[${index}].${name} is negative.`)
  }
  string(item.title, `markets[${index}].title`)
  return item as unknown as DemoProjectionMarket
}

function parsePosition(value: unknown, index: number): DemoProjectionPosition {
  const item = record(value, `positions[${index}]`)
  const marketId = string(item.marketId, `positions[${index}].marketId`)
  if (!POST_IDS.some((postId) => marketId === `prediction-${postId}`))
    throw new Error(`positions[${index}] references an unknown market.`)
  exactKeys(item, POSITION_KEYS, `positions[${index}]`)
  const wallet = address(item.wallet, `positions[${index}].wallet`)
  const sgtMint = string(item.sgtMint, `positions[${index}].sgtMint`)
  if (sgtMint !== `demo-liquidity:${wallet}`)
    throw new Error(`positions[${index}] is not canonical demo liquidity.`)
  if (!['yes', 'no'].includes(string(item.side, `positions[${index}].side`)))
    throw new Error(`positions[${index}] has an invalid side.`)
  uint(item.stake, `positions[${index}].stake`)
  const entryYesBps = integer(item.entryYesBps, `positions[${index}].entryYesBps`)
  if (
    entryYesBps < 0 ||
    entryYesBps > 10_000 ||
    item.claimable !== '0' ||
    item.claimed !== false ||
    item.demo !== true
  )
    throw new Error(`positions[${index}] has invalid state.`)
  return item as unknown as DemoProjectionPosition
}

export function parsePredictionProjection(value: unknown): PredictionProjection {
  const root = record(value, 'projection')
  exactKeys(root, ROOT_KEYS, 'projection')
  if (root.version !== 1 || root.cluster !== 'devnet')
    throw new Error('Projection version/cluster is invalid.')
  const programId = address(root.programId, 'programId')
  const skrMint = address(root.skrMint, 'skrMint')
  const generatedAt = iso(root.generatedAt, 'generatedAt')
  if (!Array.isArray(root.markets) || root.markets.length < 3 || root.markets.length > POST_IDS.length)
    throw new Error('Projection must contain a reviewed prefix of active feed markets.')
  if (!Array.isArray(root.positions)) throw new Error('Projection positions must be an array.')
  const markets = root.markets.map(parseMarket)
  const positions = root.positions.map(parsePosition)
  const marketIds = new Set(markets.map(({ id }) => id))
  const positionIds = new Set<string>()
  for (const market of markets) {
    if (market.onchainAddress !== deriveMarket(market.onchainMarketId, programId).toBase58())
      throw new Error(`${market.id} is not the canonical market PDA.`)
    const itsPositions = positions.filter((position) => position.marketId === market.id)
    const expectedDemoPositions = market.minParticipantsPerSide * 2
    if (itsPositions.length !== expectedDemoPositions)
      throw new Error(`${market.id} does not contain its exact demo-liquidity positions.`)
    if (market.participantCount < expectedDemoPositions)
      throw new Error(`${market.id} participant count is below its projected demo liquidity.`)
  }
  for (const position of positions) {
    if (!marketIds.has(position.marketId)) throw new Error(`${position.marketId} is missing.`)
    const identity = `${position.marketId}:${position.sgtMint}`
    if (positionIds.has(identity)) throw new Error(`Duplicate projected position ${identity}.`)
    positionIds.add(identity)
  }
  return { version: 1, cluster: 'devnet', programId, skrMint, generatedAt, markets, positions }
}

function metric(value: PredictionMarketAccount['metric']): PredictionMarket['metric'] {
  return value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`) as PredictionMarket['metric']
}
function secondsIso(seconds: string | bigint | number) {
  return new Date(Number(BigInt(seconds) * 1_000n)).toISOString()
}
function assertMarketOnchain(projected: DemoProjectionMarket, chain: PredictionMarketAccount) {
  if (
    chain.version !== 1 ||
    chain.state !== 'open' ||
    chain.outcome !== 'undecided' ||
    chain.proposedValue !== '0' ||
    chain.proposedAt !== '0' ||
    chain.evidenceHash !== '0'.repeat(64) ||
    chain.winningStakeClaimed !== '0' ||
    chain.payoutClaimed !== '0'
  )
    throw new Error(`${projected.id} is not an untouched open market.`)
  const expected = {
    address: projected.onchainAddress,
    marketId: projected.onchainMarketId,
    creatorWallet: projected.creatorWallet,
    creatorIdentityHash: projected.creatorIdentityHash,
    postHash: projected.postHash,
    rulesHash: projected.rulesHash,
    metric: projected.metric,
    target: String(projected.target),
    backingThreshold: projected.backingThreshold,
    predictionClosesAt: projected.predictionClosesAt,
    observationStartsAt: projected.observationStartsAt,
    observationEndsAt: projected.observationEndsAt,
    finalityGraceEndsAt: projected.finalityGraceEndsAt,
    yesStake: projected.yesStake,
    noStake: projected.noStake,
    participantCount: projected.participantCount,
    yesParticipants: projected.yesParticipants,
    noParticipants: projected.noParticipants,
    minParticipantsPerSide: projected.minParticipantsPerSide,
    minStake: projected.minStake,
    maxStake: projected.maxStake,
  }
  const actual = {
    address: chain.address,
    marketId: chain.marketId,
    creatorWallet: chain.creatorWallet,
    creatorIdentityHash: chain.creatorIdentityHash,
    postHash: chain.postHash,
    rulesHash: chain.rulesHash,
    metric: metric(chain.metric),
    target: chain.target,
    backingThreshold: chain.backingThreshold,
    predictionClosesAt: secondsIso(chain.predictionClose),
    observationStartsAt: secondsIso(chain.observationStart),
    observationEndsAt: secondsIso(chain.observationEnd),
    finalityGraceEndsAt: secondsIso(BigInt(chain.observationEnd) + BigInt(chain.finalityGraceSeconds)),
    yesStake: chain.totalYes,
    noStake: chain.totalNo,
    participantCount: chain.participantsYes + chain.participantsNo,
    yesParticipants: chain.participantsYes,
    noParticipants: chain.participantsNo,
    minParticipantsPerSide: chain.minParticipantsPerSide,
    minStake: chain.stakeMin,
    maxStake: chain.stakeCap,
  }
  if (!isDeepStrictEqual(actual, expected))
    throw new Error(`${projected.id} differs from finalized onchain state.`)
}
function assertPositionOnchain(projected: DemoProjectionPosition, chain: PredictionPositionAccount) {
  if (
    chain.owner !== projected.wallet ||
    chain.identityHash !== predictionIdentityHash(projected.sgtMint) ||
    chain.side !== projected.side ||
    chain.stake !== projected.stake ||
    chain.entryYesBps !== projected.entryYesBps ||
    chain.claimed !== projected.claimed
  )
    throw new Error(`${projected.marketId}/${projected.sgtMint} differs from finalized onchain state.`)
}

export async function verifyPredictionProjectionOnchain(
  projection: PredictionProjection,
  client: ProjectionClient,
) {
  if (
    client.programId.toBase58() !== projection.programId ||
    client.skrMint.toBase58() !== projection.skrMint
  )
    throw new Error('Projection client does not match its program and Test SKR mint.')
  const decimals = await client.readSkrMintDecimals('finalized')
  for (const market of projection.markets) {
    if (market.quoteDecimals !== decimals) throw new Error(`${market.id} has the wrong Test SKR decimals.`)
    const chainMarket = await client.readMarket(market.onchainAddress, 'finalized')
    assertMarketOnchain(market, chainMarket)
    const expectedPositions = projection.positions.filter((position) => position.marketId === market.id)
    const actualPositions = await client.listPositionsByMarket(market.onchainAddress, 'finalized')
    if (actualPositions.length !== expectedPositions.length)
      throw new Error(`${market.id} has an unexpected onchain position count.`)
    for (const position of expectedPositions) {
      const chain = await client.readPosition({
        market: market.onchainAddress,
        identityHash: predictionIdentityHash(position.sgtMint),
        commitment: 'finalized',
      })
      if (
        !chain ||
        chain.address !==
          derivePosition(
            market.onchainAddress,
            predictionIdentityHash(position.sgtMint),
            projection.programId,
          ).toBase58()
      )
        throw new Error(`${market.id}/${position.sgtMint} is missing its canonical position PDA.`)
      assertPositionOnchain(position, chain)
    }
  }
}

async function verifySourcePosts(projection: PredictionProjection, repository: ProjectionRepository) {
  for (const market of projection.markets) {
    const post = (await repository.getPost(market.postId)) as Post | null
    if (!post || post.demo !== true) throw new Error(`${market.postId} is not the reviewed demo source post.`)
  }
}

async function verifyStored(projection: PredictionProjection, repository: ProjectionRepository) {
  for (const market of projection.markets) {
    const stored = await repository.getPredictionMarket(market.id)
    if (!isDeepStrictEqual(stored, market)) throw new Error(`${market.id} database projection differs.`)
  }
  for (const position of projection.positions) {
    const stored = await repository.getPredictionPositionForIdentity(position.marketId, position.sgtMint)
    if (!isDeepStrictEqual(stored, position))
      throw new Error(`${position.marketId}/${position.sgtMint} database projection differs.`)
  }
}

export async function importPredictionProjection(
  projection: PredictionProjection,
  repository: ProjectionRepository,
  mode: 'dry-run' | 'verify' | 'apply',
) {
  await verifySourcePosts(projection, repository)
  if (mode === 'apply') {
    for (const market of projection.markets) await repository.putPredictionMarket(market)
    for (const position of projection.positions) await repository.putPredictionPosition(position)
  }
  if (mode !== 'dry-run') await verifyStored(projection, repository)
  return { mode, marketCount: projection.markets.length, positionCount: projection.positions.length }
}
