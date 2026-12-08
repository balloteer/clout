export type PredictionSide = 'yes' | 'no'
export type PredictionOutcome = PredictionSide | 'void' | null
export type PredictionPhase =
  | 'prediction'
  | 'open'
  | 'observation'
  | 'observing'
  | 'locked'
  | 'resolving'
  | 'proposed'
  | 'resolution_pending'
  | 'resolved'
  | 'finalized'
  | 'void'

export type PredictionPosition = {
  side: PredictionSide
  stake: string
  entryYesBps: number
  claimable: string
  claimed: boolean
}

export type PredictionView = {
  id: string
  postId: string
  title: string
  metric: 'likes' | 'comments' | 'backers' | 'momentum' | string
  target: number | string
  backingThreshold: string
  phase: PredictionPhase
  predictionClosesAt: string
  observationEndsAt: string
  yesStake: string
  noStake: string
  /** Crowd stake split in basis points. This is not a probability. */
  yesBps: number
  participantCount: number
  yesParticipants: number
  noParticipants: number
  minParticipantsPerSide: number
  minStake: string
  maxStake: string
  quoteDecimals: number
  demo: boolean
  outcome: PredictionOutcome
  currentValue?: number | string | null
  observedValue: number | string | null
  evidenceHash: string | null
  targetCalibration?: {
    version: 'clout-target-v1'
    source: string
    metric: 'momentum' | 'uniqueLikers' | 'uniqueCommenters' | 'qualifiedBackers'
    target: number
    expectedValue: number
    lowerBound: number
    upperBound: number
    projectedEligibleAudience: number
    deterministicOffsetBps: number
    baseline: {
      windowSeconds: number
      eligibleAudience: number
      uniqueLikers: number
      uniqueCommenters: number
      qualifiedBackers: number
    }
  } | null
  position: PredictionPosition | null
}

export type PredictionPortfolio = {
  active: PredictionView[]
  history: PredictionView[]
  /** Present only when the API has enough resolved positions to calculate it. */
  accuracyBps?: number
  /** Present only when the API has a resolved winning streak. */
  streak?: number
}

export function normalizePredictionPortfolio(
  value: PredictionPortfolio | (Omit<PredictionPortfolio, 'history'> & { resolved?: PredictionView[] }),
): PredictionPortfolio {
  const legacyHistory = 'resolved' in value ? value.resolved : undefined
  return {
    active: Array.isArray(value.active) ? value.active : [],
    history: 'history' in value && Array.isArray(value.history) ? value.history : (legacyHistory ?? []),
    ...(typeof value.accuracyBps === 'number' ? { accuracyBps: value.accuracyBps } : {}),
    ...(typeof value.streak === 'number' ? { streak: value.streak } : {}),
  }
}

export function normalizedPredictionPhase(phase: PredictionPhase) {
  if (phase === 'open') return 'prediction' as const
  if (phase === 'locked' || phase === 'observing') return 'observation' as const
  if (phase === 'resolution_pending' || phase === 'proposed') return 'resolving' as const
  if (phase === 'finalized') return 'resolved' as const
  return phase
}

export function boundedYesBps(value: number) {
  return Number.isFinite(value) ? Math.max(0, Math.min(10000, Math.round(value))) : 0
}

export function crowdSplit(view: Pick<PredictionView, 'yesBps'>) {
  const yes = boundedYesBps(view.yesBps)
  return { yes, no: 10000 - yes }
}

export function formatPercentBps(value: number) {
  const bounded = boundedYesBps(value)
  const whole = Math.floor(bounded / 100)
  const fraction = bounded % 100
  return `${whole}${fraction ? `.${fraction.toString().padStart(2, '0').replace(/0+$/, '')}` : ''}%`
}

export function compactRemaining(target: string, now = Date.now()) {
  const milliseconds = Date.parse(target) - now
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return 'closed'
  const minutes = Math.ceil(milliseconds / 60000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.ceil(minutes / 60)
  if (hours < 48) return `${hours}h`
  return `${Math.ceil(hours / 24)}d`
}

export function predictionCountdown(view: PredictionView, now = Date.now()) {
  const phase = normalizedPredictionPhase(view.phase)
  if (phase === 'prediction')
    return { label: 'Calls lock in', remaining: compactRemaining(view.predictionClosesAt, now) }
  if (phase === 'observation')
    return { label: 'Result window ends', remaining: compactRemaining(view.observationEndsAt, now) }
  if (phase === 'resolving') return { label: 'Resolution', remaining: 'checking evidence' }
  if (phase === 'void') return { label: 'Result', remaining: 'void · stakes returned' }
  return { label: 'Result', remaining: view.outcome ? view.outcome.toUpperCase() : 'resolved' }
}

export function predictionMetricLabel(metric: PredictionView['metric']) {
  if (metric === 'likes' || metric === 'unique_likers') return 'Eligible likes'
  if (metric === 'comments' || metric === 'unique_commenters') return 'Eligible comments'
  if (metric === 'backers' || metric === 'qualified_backers') return 'Qualified backers'
  if (metric === 'momentum') return 'Momentum'
  return metric.replaceAll('_', ' ')
}

export function predictionProgress(
  view: Pick<PredictionView, 'currentValue' | 'observedValue' | 'target' | 'metric'>,
) {
  const current = finiteNonNegative(view.currentValue ?? view.observedValue)
  const target = finitePositive(view.target)
  if (current === null || target === null) return null
  return {
    current,
    target,
    metricLabel: predictionMetricLabel(view.metric),
    progressBps: Math.min(10_000, Math.round((current / target) * 10_000)),
  }
}

export function exactPredictionRule(view: PredictionView) {
  const target = `${view.target}`
  const backingThreshold = displayPredictionAtomic(view.backingThreshold, view.quoteDecimals)
  const eligibility =
    ' Eligible means a verified Seeker identity other than the creator or anyone who called this market.'
  if (view.metric === 'likes' || view.metric === 'unique_likers')
    return `YES wins if at least ${target} new eligible Seekers still like this post when the observation window ends.${eligibility}`
  if (view.metric === 'comments' || view.metric === 'unique_commenters')
    return `YES wins if at least ${target} eligible Seekers each leave an 8+ character comment during the observation window.${eligibility}`
  if (view.metric === 'backers' || view.metric === 'qualified_backers')
    return `YES wins if at least ${target} eligible Seekers each add ${backingThreshold} SKR or more in net finalized Clout backing during the observation window.${eligibility}`
  if (view.metric === 'momentum')
    return `YES wins at ${target} Momentum. Momentum = eligible likes + 3× eligible 8+ character commenters + 8× eligible backers. Each backer must add ${backingThreshold} SKR in net finalized Clout backing during the observation window.${eligibility}`
  return `YES wins when the published ${view.metric} result reaches ${target} before the observation window ends.`
}

function displayPredictionAtomic(value: string, decimals: number) {
  if (!/^\d+$/.test(value) || !Number.isInteger(decimals) || decimals < 0) return value
  const raw = BigInt(value)
  const base = 10n ** BigInt(decimals)
  const fraction = (raw % base).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${raw / base}${fraction ? `.${fraction}` : ''}`
}

function finiteNonNegative(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === '') return null
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function finitePositive(value: number | string) {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function remainingStakeCapacity(view: PredictionView) {
  const productCap = 100n * 10n ** BigInt(view.quoteDecimals)
  const configuredMaximum = BigInt(view.maxStake)
  const maximum = configuredMaximum < productCap ? configuredMaximum : productCap
  const existing = BigInt(view.position?.stake ?? '0')
  return maximum > existing ? maximum - existing : 0n
}

export function maximumPredictionStake(view: PredictionView, balance: string | null) {
  const capacity = remainingStakeCapacity(view)
  if (balance === null) return 0n
  const available = BigInt(balance)
  return available < capacity ? available : capacity
}

export function estimatePredictionPayout(view: PredictionView, side: PredictionSide, addedStake: string) {
  const amount = BigInt(addedStake)
  const yes = BigInt(view.yesStake) + (side === 'yes' ? amount : 0n)
  const no = BigInt(view.noStake) + (side === 'no' ? amount : 0n)
  const winningPool = side === 'yes' ? yes : no
  if (winningPool <= 0n) return 0n
  const total = yes + no
  const userStake = BigInt(view.position?.side === side ? view.position.stake : '0') + amount
  return (userStake * total) / winningPool
}

export function predictionResult(view: PredictionView) {
  if (!view.position || !view.outcome || view.outcome === 'void') return null
  return view.position.side === view.outcome ? 'won' : 'lost'
}
