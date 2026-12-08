import { createHash } from 'node:crypto'

export type CalibratedMetric = 'momentum' | 'uniqueLikers' | 'uniqueCommenters' | 'qualifiedBackers'

export type CloutBaselineSignals = {
  /** Stable identifier for the first-party snapshot or reviewed seed cohort. */
  source: string
  windowSeconds: number
  eligibleAudience: number
  uniqueLikers: number
  uniqueCommenters: number
  qualifiedBackers: number
}

export type TargetCalibration = {
  version: 'clout-target-v1'
  source: string
  metric: CalibratedMetric
  target: number
  expectedValue: number
  lowerBound: number
  upperBound: number
  projectedEligibleAudience: number
  deterministicOffsetBps: number
  baseline: Omit<CloutBaselineSignals, 'source'>
}

/** Human-made, vertical clips selected for the current devnet prediction demo. */
export const predictionDemoPostIds = [
  'youtube-_72h8SbCgqE',
  'youtube-UW2tv5OOpgI',
  'youtube-HKdAMTdCcwA',
] as const

const additionalCuratedPredictionPostIds = [
  'youtube-8nlWfe0Ja7k',
  'x-1991160618393506023',
  'x-2092953519162794455',
  'x-2094722038090871169',
  'x-2005940485718958128',
  'x-2107505136323219524',
] as const

const bundledPredictionPostIds = [
  'big-buck-bunny',
  'sintel',
  ...Array.from({ length: 48 }, (_, index) => `sample-${String(index + 3).padStart(3, '0')}`),
] as const

/** Exact active feed coverage. The first three entries preserve the deployed submission markets. */
export const predictionFeedPostIds = [
  ...predictionDemoPostIds,
  ...additionalCuratedPredictionPostIds,
  ...bundledPredictionPostIds,
] as const

/**
 * Stable database identity for a projected market. The three submission
 * markets keep their deployed IDs; successor markets include their immutable
 * on-chain ID so an older market for the same post can remain queryable.
 */
export function predictionProjectionId(postId: string, onchainMarketId: string) {
  if (!predictionFeedPostIds.some((reviewedPostId) => reviewedPostId === postId))
    throw new Error('postId is not in the reviewed prediction feed.')
  if (!/^(0|[1-9]\d*)$/.test(onchainMarketId))
    throw new Error('onchainMarketId must be a canonical unsigned integer.')
  return predictionDemoPostIds.some((demoPostId) => demoPostId === postId)
    ? `prediction-${postId}`
    : `prediction-${postId}-market-${onchainMarketId}`
}

const CALIBRATION_DOMAIN = 'clout:target-calibration:v1\0'

function finiteInteger(value: number, name: string, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${name} is invalid.`)
}

function betaBinomialMoments(successes: number, trials: number, futureTrials: number) {
  const alpha = successes + 0.5
  const beta = trials - successes + 0.5
  const total = alpha + beta
  const mean = (futureTrials * alpha) / total
  const variance = (futureTrials * alpha * beta * (total + futureTrials)) / (total * total * (total + 1))
  return { mean, variance }
}

/**
 * Places the target near the posterior predictive median so neither outcome is
 * deliberately easy. Inputs are Clout-owned eligible activity; this boundary
 * intentionally accepts no upstream-platform counters.
 */
export function calibratePredictionTarget(input: {
  postId: string
  metric: CalibratedMetric
  observationSeconds: number
  baseline: CloutBaselineSignals
}): TargetCalibration {
  const { baseline } = input
  if (!input.postId.trim()) throw new Error('postId is required.')
  if (!baseline.source.trim()) throw new Error('baseline.source is required.')
  finiteInteger(input.observationSeconds, 'observationSeconds', 1)
  finiteInteger(baseline.windowSeconds, 'baseline.windowSeconds', 1)
  finiteInteger(baseline.eligibleAudience, 'baseline.eligibleAudience', 1)
  for (const [name, value] of Object.entries({
    uniqueLikers: baseline.uniqueLikers,
    uniqueCommenters: baseline.uniqueCommenters,
    qualifiedBackers: baseline.qualifiedBackers,
  })) {
    finiteInteger(value, `baseline.${name}`)
    if (value > baseline.eligibleAudience) throw new Error(`baseline.${name} exceeds the eligible audience.`)
  }

  // Unique reach grows sublinearly because the same Seeker may return during a
  // longer window. Square-root scaling avoids assuming every view is a new user.
  const projectedEligibleAudience = Math.max(
    1,
    Math.round(baseline.eligibleAudience * Math.sqrt(input.observationSeconds / baseline.windowSeconds)),
  )
  const moments = {
    uniqueLikers: betaBinomialMoments(
      baseline.uniqueLikers,
      baseline.eligibleAudience,
      projectedEligibleAudience,
    ),
    uniqueCommenters: betaBinomialMoments(
      baseline.uniqueCommenters,
      baseline.eligibleAudience,
      projectedEligibleAudience,
    ),
    qualifiedBackers: betaBinomialMoments(
      baseline.qualifiedBackers,
      baseline.eligibleAudience,
      projectedEligibleAudience,
    ),
  }
  const selected =
    input.metric === 'momentum'
      ? {
          mean:
            moments.uniqueLikers.mean + 3 * moments.uniqueCommenters.mean + 8 * moments.qualifiedBackers.mean,
          variance:
            moments.uniqueLikers.variance +
            9 * moments.uniqueCommenters.variance +
            64 * moments.qualifiedBackers.variance,
        }
      : moments[input.metric]
  const standardDeviation = Math.sqrt(selected.variance)
  const digest = createHash('sha256')
    .update(CALIBRATION_DOMAIN)
    .update(input.postId)
    .update('\0')
    .update(input.metric)
    .digest()
  // At most +/-0.20 sigma: varied enough to avoid repeated round thresholds,
  // still centered in the genuinely uncertain region around the median.
  const deterministicOffsetBps = Math.round((digest.readUInt32BE(0) / 0xffffffff - 0.5) * 4_000)
  const rawTarget = selected.mean + standardDeviation * (deterministicOffsetBps / 10_000)
  const maximum = input.metric === 'momentum' ? projectedEligibleAudience * 12 : projectedEligibleAudience
  const target = Math.max(1, Math.min(maximum, Math.round(rawTarget)))
  const lowerBound = Math.max(0, Math.floor(selected.mean - standardDeviation))
  const upperBound = Math.min(maximum, Math.ceil(selected.mean + standardDeviation))

  return {
    version: 'clout-target-v1',
    source: baseline.source,
    metric: input.metric,
    target,
    expectedValue: Number(selected.mean.toFixed(3)),
    lowerBound,
    upperBound,
    projectedEligibleAudience,
    deterministicOffsetBps,
    baseline: {
      windowSeconds: baseline.windowSeconds,
      eligibleAudience: baseline.eligibleAudience,
      uniqueLikers: baseline.uniqueLikers,
      uniqueCommenters: baseline.uniqueCommenters,
      qualifiedBackers: baseline.qualifiedBackers,
    },
  }
}

export function predictionQuestion(metric: CalibratedMetric, target: number) {
  finiteInteger(target, 'target', 1)
  if (metric === 'momentum') return `Will this video hit ${target} Momentum?`
  if (metric === 'uniqueLikers') return `Will ${target} verified Seekers like this?`
  if (metric === 'uniqueCommenters') return `Will ${target} verified Seekers join the conversation?`
  return `Will ${target} verified Seekers back this post?`
}

export const judgeDemoCaller = {
  wallet: 'FHGzadSUagqtU7tFerCuP8xsRyDq6njPgx5992NfPXim',
  sgtMint: '2PcHkY7ccsfLGbx6pRADdThFB9NN2qvWo7EKDqEiXV6y',
  label: 'Judge demo caller',
  role: 'judge-demo-caller-not-market-creator',
} as const

export const sourcePostPublisher = {
  wallet: 'HDXHbGGRibekDCYGHABe16PAzKJWezgbwBniG37KBHGp',
  label: 'Source post publisher',
  role: 'source-publisher-and-market-creator',
} as const

// The source publisher has no SGT. This names the wallet-backed identity used by
// the demo market without representing it as an SGT mint.
export const sourcePublisherWalletIdentity = `wallet:${sourcePostPublisher.wallet}` as const

export function predictionIdentityHash(identity: string) {
  return createHash('sha256').update('clout:sgt-identity:v1\0').update(identity).digest('hex')
}

export function bootstrapTimeline(now: number, index: number) {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(index) || index < 0)
    throw new Error('Invalid bootstrap timeline input.')
  const kind = index % 4
  return kind === 0
    ? { close: now + 30 * 24 * 60 * 60, observationSeconds: 2 * 24 * 60 * 60, grace: 900, challenge: 900 }
    : kind === 1
      ? { close: now + 30 * 24 * 60 * 60, observationSeconds: 4 * 60 * 60, grace: 300, challenge: 300 }
      : kind === 2
        ? { close: now + 30 * 24 * 60 * 60, observationSeconds: 20 * 60, grace: 60, challenge: 60 }
        : { close: now + 30 * 24 * 60 * 60, observationSeconds: 2 * 60 * 60, grace: 300, challenge: 300 }
}

export function shouldInitializeMissingConfig(mode: string, error: unknown) {
  return (
    mode === 'run' &&
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ACCOUNT_NOT_FOUND'
  )
}
