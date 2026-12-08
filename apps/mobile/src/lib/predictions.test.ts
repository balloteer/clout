import test from 'node:test'
import assert from 'node:assert/strict'
import {
  crowdSplit,
  estimatePredictionPayout,
  exactPredictionRule,
  maximumPredictionStake,
  normalizePredictionPortfolio,
  predictionCountdown,
  predictionMetricLabel,
  predictionProgress,
  type PredictionView,
} from './predictions'

const view: PredictionView = {
  id: 'call-1',
  postId: 'post-1',
  title: 'Will this post break out?',
  metric: 'momentum',
  target: 100,
  backingThreshold: '10000000',
  phase: 'open',
  predictionClosesAt: '2026-12-07T12:14:00.000Z',
  observationEndsAt: '2026-12-07T18:00:00.000Z',
  yesStake: '60000000',
  noStake: '40000000',
  yesBps: 6000,
  participantCount: 4,
  yesParticipants: 3,
  noParticipants: 1,
  minParticipantsPerSide: 2,
  minStake: '5000000',
  maxStake: '100000000',
  quoteDecimals: 6,
  demo: true,
  outcome: null,
  observedValue: null,
  evidenceHash: null,
  position: { side: 'yes', stake: '25000000', entryYesBps: 5500, claimable: '0', claimed: false },
}

test('crowd split is bounded and never presented as a probability', () => {
  assert.deepEqual(crowdSplit({ yesBps: 6200 }), { yes: 6200, no: 3800 })
  assert.deepEqual(crowdSplit({ yesBps: 12000 }), { yes: 10000, no: 0 })
})

test('countdown follows the lock and observation windows', () => {
  assert.deepEqual(predictionCountdown(view, Date.parse('2026-12-07T12:00:00.000Z')), {
    label: 'Calls lock in',
    remaining: '14m',
  })
  assert.deepEqual(
    predictionCountdown({ ...view, phase: 'locked' }, Date.parse('2026-12-07T17:15:00.000Z')),
    { label: 'Result window ends', remaining: '45m' },
  )
})

test('stake and estimated payout include an existing same-side position', () => {
  assert.equal(maximumPredictionStake(view, '50000000'), 50000000n)
  assert.equal(
    maximumPredictionStake({ ...view, maxStake: '999000000', position: null }, '999000000'),
    100000000n,
    'the client enforces the 100 SKR product cap even if configuration is looser',
  )
  assert.equal(estimatePredictionPayout(view, 'yes', '25000000'), 73529411n)
  assert.equal(maximumPredictionStake(view, null), 0n, 'unknown balance never assumes spendable SKR')
})

test('portfolio aliases and exact momentum rules remain explicit', () => {
  const portfolio = normalizePredictionPortfolio({
    active: [view],
    resolved: [{ ...view, phase: 'resolved' }],
  })
  assert.equal(portfolio.history.length, 1)
  assert.match(
    exactPredictionRule(view),
    /eligible likes \+ 3× eligible 8\+ character commenters \+ 8× eligible backers/,
  )
  assert.doesNotMatch(exactPredictionRule(view), /probability/i)
})

test('live progress uses the current value and caps only the visual percentage', () => {
  assert.deepEqual(predictionProgress({ ...view, currentValue: 64 }), {
    current: 64,
    target: 100,
    metricLabel: 'Momentum',
    progressBps: 6400,
  })
  assert.deepEqual(predictionProgress({ ...view, currentValue: 125 }), {
    current: 125,
    target: 100,
    metricLabel: 'Momentum',
    progressBps: 10000,
  })
  assert.equal(predictionProgress({ ...view, currentValue: null }), null)
  assert.equal(predictionMetricLabel('unique_commenters'), 'Eligible comments')
})
