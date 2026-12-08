import assert from 'node:assert/strict'
import test from 'node:test'
import {
  judgeDemoCaller,
  predictionIdentityHash,
  sourcePostPublisher,
  sourcePublisherWalletIdentity,
} from '../../../packages/predictions/scripts/bootstrap-plan.js'
import type { PredictionMarket, SocialAction } from '../src/domain.js'
import { buildPredictionEvidence } from '../src/prediction-evidence.js'

const market: PredictionMarket = {
  id: 'prediction-x-2098379694240338135',
  postId: 'x-2098379694240338135',
  onchainMarketId: '0',
  onchainAddress: '11111111111111111111111111111111',
  postHash: '1'.repeat(64),
  rulesHash: '2'.repeat(64),
  creatorWallet: sourcePostPublisher.wallet,
  creatorSgtMint: sourcePublisherWalletIdentity,
  creatorIdentityHash: predictionIdentityHash(sourcePublisherWalletIdentity),
  title: 'Will one verified Seeker like this?',
  metric: 'unique_likers',
  target: 1,
  backingThreshold: '0',
  phase: 'observing',
  predictionClosesAt: '2026-12-08T00:00:00.000Z',
  observationStartsAt: '2026-12-08T00:00:00.000Z',
  observationEndsAt: '2026-12-08T01:00:00.000Z',
  finalityGraceEndsAt: '2026-12-08T01:01:00.000Z',
  challengeEndsAt: null,
  yesStake: '1',
  noStake: '1',
  participantCount: 0,
  yesParticipants: 0,
  noParticipants: 0,
  minParticipantsPerSide: 0,
  minStake: '1',
  maxStake: '100',
  quoteDecimals: 0,
  demo: true,
  outcome: null,
  observedValue: null,
  evidenceHash: null,
  evidenceComplete: true,
  postRemoved: false,
  policyVersion: 1,
  queryVersion: 'clout-prediction-v1',
}

const action = (overrides: Partial<SocialAction>): SocialAction => ({
  sequence: '1',
  id: 'action-1',
  postId: market.postId,
  wallet: judgeDemoCaller.wallet,
  sgtMint: judgeDemoCaller.sgtMint,
  kind: 'like',
  sourceId: null,
  bodyLength: null,
  policyVersion: 1,
  verification: 'verified',
  createdAt: '2026-12-08T00:30:00.000Z',
  ...overrides,
})

test('wallet identity keeps the source publisher excluded and the real Seeker demo caller eligible', () => {
  const evidence = buildPredictionEvidence({
    market,
    positions: [],
    actions: [
      action({
        wallet: sourcePostPublisher.wallet,
        sgtMint: 'publisher-attempted-mint',
      }),
      action({ id: 'action-2', sequence: '2' }),
    ],
    events: [],
    coverageComplete: true,
  })
  assert.equal(evidence.creatorSgtMint, sourcePublisherWalletIdentity)
  assert.equal(evidence.creatorIdentityHash, predictionIdentityHash(sourcePublisherWalletIdentity))
  assert.equal(evidence.uniqueLikers, 1)
  assert.equal(evidence.eligibleIdentityCount, 1)
  assert.equal(evidence.excludedIdentityCount, 1)
  assert.equal(evidence.outcome, 'yes')
  assert.ok(!evidence.voidReasons.includes('MISSING_CREATOR_IDENTITY'))
})
