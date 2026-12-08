import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import type { BuiltTrade, MarketService } from '@clout/markets'
import type { PredictionClient, PredictionMarketAccount, PredictionPositionAccount } from '@clout/predictions'
import { Keypair } from '@solana/web3.js'
import { createApp } from '../src/app.js'
import type { PredictionMarket } from '../src/domain.js'
import { MemoryRepository } from '../src/memory.js'
import { SolanaPredictionAdapter } from '../src/prediction-adapter.js'
import { buildPredictionEvidence } from '../src/prediction-evidence.js'
import {
  PredictionService,
  seekerIdentityHash,
  type PredictionAdapter,
  type PredictionTransactionEnvelope,
} from '../src/prediction-service.js'

const creator = Keypair.generate().publicKey.toBase58()
const predictor = Keypair.generate().publicKey.toBase58()
const creatorSgtMint = Keypair.generate().publicKey.toBase58()
const predictorSgtMint = Keypair.generate().publicKey.toBase58()

const market = (): PredictionMarket => ({
  id: 'recovery-market',
  postId: 'big-buck-bunny',
  onchainMarketId: '7',
  onchainAddress: Keypair.generate().publicKey.toBase58(),
  postHash: '11'.repeat(32),
  rulesHash: '22'.repeat(32),
  creatorWallet: creator,
  creatorSgtMint,
  creatorIdentityHash: seekerIdentityHash(creatorSgtMint),
  title: 'Will this post reach 12 Momentum?',
  metric: 'momentum',
  target: 12,
  backingThreshold: '100',
  phase: 'open',
  predictionClosesAt: '2030-01-01T00:00:00.000Z',
  observationStartsAt: '2030-01-01T00:00:00.000Z',
  observationEndsAt: '2030-01-02T00:00:00.000Z',
  finalityGraceEndsAt: '2030-01-02T00:05:00.000Z',
  challengeEndsAt: null,
  yesStake: '0',
  noStake: '0',
  participantCount: 0,
  yesParticipants: 0,
  noParticipants: 0,
  minParticipantsPerSide: 1,
  minStake: '10',
  maxStake: '1000',
  quoteDecimals: 6,
  demo: false,
  outcome: null,
  observedValue: null,
  evidenceHash: null,
  evidenceComplete: true,
  postRemoved: false,
  policyVersion: 1,
  queryVersion: 'prediction-v1',
})

const accountFor = (
  stored: PredictionMarket,
  positions: PredictionPositionAccount[],
): PredictionMarketAccount => ({
  address: stored.onchainAddress,
  version: 1,
  config: Keypair.generate().publicKey.toBase58(),
  marketId: stored.onchainMarketId,
  creatorWallet: stored.creatorWallet,
  creatorIdentityHash: stored.creatorIdentityHash!,
  postHash: stored.postHash,
  rulesHash: stored.rulesHash,
  metric: 'momentum',
  target: String(stored.target),
  backingThreshold: stored.backingThreshold,
  predictionClose: String(Date.parse(stored.predictionClosesAt) / 1000),
  observationStart: String(Date.parse(stored.observationStartsAt) / 1000),
  observationEnd: String(Date.parse(stored.observationEndsAt) / 1000),
  finalityGraceSeconds: 300,
  challengeDelaySeconds: 60,
  stakeMin: stored.minStake,
  stakeCap: stored.maxStake,
  minParticipantsPerSide: stored.minParticipantsPerSide,
  resolver: Keypair.generate().publicKey.toBase58(),
  totalYes: positions
    .filter((position) => position.side === 'yes')
    .reduce((total, position) => total + BigInt(position.stake), 0n)
    .toString(),
  totalNo: positions
    .filter((position) => position.side === 'no')
    .reduce((total, position) => total + BigInt(position.stake), 0n)
    .toString(),
  participantsYes: positions.filter((position) => position.side === 'yes').length,
  participantsNo: positions.filter((position) => position.side === 'no').length,
  proposedValue: '0',
  proposedAt: '0',
  evidenceHash: '0'.repeat(64),
  state: 'open',
  outcome: 'undecided',
  winningStakeClaimed: '0',
  payoutClaimed: '0',
  bump: 1,
  vaultBump: 1,
  vaultAuthorityBump: 1,
})

const positionFor = (stored: PredictionMarket, amount = '25'): PredictionPositionAccount => ({
  address: Keypair.generate().publicKey.toBase58(),
  market: stored.onchainAddress,
  owner: predictor,
  identityHash: seekerIdentityHash(predictorSgtMint),
  side: 'yes',
  stake: amount,
  claimed: false,
  entryYesBps: 5_000,
  bump: 1,
})

function adapterHarness(
  repository: MemoryRepository,
  stored: PredictionMarket,
  chainPositions: PredictionPositionAccount[],
  blockTime: number | null = Date.parse('2029-01-01T00:00:00.000Z') / 1_000,
) {
  const client = {
    skrMint: Keypair.generate().publicKey,
    connection: { getBlockTime: async () => blockTime },
    buildPlacePrediction: async (input: { predictor: string }) => ({
      transactionBase64: 'gatekeeper-signed-transaction',
      messageBase64: 'gatekeeper-signed-message',
      blockhash: 'recent-blockhash',
      lastValidBlockHeight: 123,
      owner: input.predictor,
      cluster: 'devnet' as const,
      simulation: { unitsConsumed: 42, slot: 9 },
    }),
    readMarket: async () => accountFor(stored, chainPositions),
    listPositionsByMarket: async () => chainPositions,
  } as unknown as PredictionClient
  return new SolanaPredictionAdapter(
    client,
    repository,
    Keypair.generate(),
    Keypair.generate(),
    stored.quoteDecimals,
    () => Date.parse('2030-01-03T00:00:00.000Z'),
  )
}

test('a direct-broadcast prepared intent is recovered through HTTP build and persisted during resolution', async () => {
  const repository = new MemoryRepository()
  const stored = market()
  repository.posts.get(stored.postId)!.creatorWallet = creator
  await repository.putPredictionMarket(stored)
  const chainPositions: PredictionPositionAccount[] = []
  const chainAdapter = adapterHarness(repository, stored, chainPositions)
  const adapter: PredictionAdapter = {
    buildPrediction: chainAdapter.buildPrediction.bind(chainAdapter),
    buildClaim: async () => {
      throw new Error('unused')
    },
    reconcile: async () => {
      throw new Error('The direct broadcast intentionally skipped callback reconciliation.')
    },
    hydrateForResolution: chainAdapter.hydrateForResolution.bind(chainAdapter),
    hydrateEventTimes: chainAdapter.hydrateEventTimes.bind(chainAdapter),
    voidMarket: async ({ market: current, evidence }) => ({
      ...current,
      phase: 'void',
      outcome: 'void',
      evidenceHash: evidence.evidenceHash,
      observedValue: evidence.observedValue,
    }),
  }
  const verifier = {
    check: async () => ({ hasSGT: true as const, mintAddress: predictorSgtMint }),
  }
  let now = Date.parse('2029-12-31T00:00:00.000Z')
  const service = new PredictionService(repository, adapter, verifier, () => now)
  const token = 'r'.repeat(43)
  await repository.putSession({
    hash: createHash('sha256').update(token).digest('hex'),
    wallet: predictor,
    expiresAt: Date.parse('2040-01-01T00:00:00.000Z'),
  })
  const { server } = createApp({
    repository,
    origin: 'https://clout.example',
    mode: 'demo',
    predictions: service,
    seeker: verifier,
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Server did not listen.')
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/predictions/${stored.id}/build`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ side: 'yes', amount: '25' }),
    })
    assert.equal(response.status, 201)
    const built = (await response.json()) as PredictionTransactionEnvelope & { intentId: string }
    const intent = await repository.getIntent(built.intentId)
    assert.equal(intent?.state, 'prepared')
    assert.equal(intent?.signature, null)

    // The wallet broadcasts the already gatekeeper-signed transaction directly,
    // then closes the app before registering its signature with the API.
    chainPositions.push(positionFor(stored))
    await repository.ingest(
      [
        {
          signature: 'historical-null-time',
          instructionPath: '0',
          slot: 10,
          wallet: predictor,
          postId: stored.postId,
          kind: 'buy',
          baseAmount: '1',
          quoteAmount: '100',
          finality: 'finalized',
          observedAt: null,
          sgtMint: predictorSgtMint,
          identityVerification: 'verified',
        },
      ],
      { source: 'test', signature: 'historical-null-time', slot: 10 },
    )
    now = Date.parse('2030-01-03T00:00:00.000Z')
    assert.deepEqual(await service.resolveDue(), { checked: 1, resolved: 1, failed: 0 })

    const recovered = await repository.getPredictionPositionForIdentity(stored.id, predictorSgtMint)
    assert.equal(recovered?.wallet, predictor)
    assert.equal(recovered?.side, 'yes')
    assert.equal(recovered?.stake, '25')
    const evidence = await repository.getPredictionEvidence(stored.id)
    assert.ok(evidence)
    assert.equal(evidence.coverageComplete, true)
    assert.ok(!evidence.voidReasons.includes('INCOMPLETE_DATA_COVERAGE'))
    assert.ok(evidence.voidReasons.includes('EMPTY_NO_POOL'))
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})

test('intent recovery fails closed when immutable owner, side, or amount does not match chain', async () => {
  const repository = new MemoryRepository(false)
  const stored = market()
  await repository.putPredictionMarket(stored)
  await repository.putIntent({
    id: 'conflicting-intent',
    wallet: predictor,
    kind: 'prediction-stake',
    postId: stored.postId,
    envelope: {
      transactionBase64: 'transaction',
      messageBase64: 'message',
      blockhash: 'blockhash',
      lastValidBlockHeight: 123,
      owner: predictor,
      cluster: 'devnet',
      simulation: { unitsConsumed: 1, slot: 1 },
      marketId: stored.id,
      sgtMint: predictorSgtMint,
      side: 'no',
      amount: '26',
    },
    signature: null,
    state: 'prepared',
    createdAt: '2029-12-31T00:00:00.000Z',
  })
  const hydrated = await adapterHarness(repository, stored, [positionFor(stored)]).hydrateForResolution(
    stored,
  )
  assert.equal(hydrated.coverageComplete, false)
  assert.deepEqual(hydrated.positions, [])
})

test('unresolved finalized block time remains an explicit evidence coverage gap', async () => {
  const repository = new MemoryRepository(false)
  const stored = market()
  const adapter = adapterHarness(repository, stored, [], null)
  const [event] = await adapter.hydrateEventTimes([
    {
      signature: 'unresolved-time',
      instructionPath: '0',
      slot: 99,
      wallet: predictor,
      postId: stored.postId,
      kind: 'buy',
      baseAmount: '1',
      quoteAmount: '100',
      finality: 'finalized',
      observedAt: null,
      sgtMint: predictorSgtMint,
      identityVerification: 'verified',
    },
  ])
  assert.equal(event.observedAt, null)
  const evidence = buildPredictionEvidence({
    market: stored,
    positions: [],
    actions: [],
    events: [event],
    coverageComplete: true,
  })
  assert.equal(evidence.coverageComplete, false)
  assert.ok(evidence.voidReasons.includes('INCOMPLETE_DATA_COVERAGE'))
})

test('verification outage rejects social mutations on active predictions without poisoning evidence', async () => {
  const repository = new MemoryRepository()
  const stored = market()
  repository.posts.get(stored.postId)!.creatorWallet = creator
  await repository.putPredictionMarket(stored)
  const ordinaryPost = [...repository.posts.values()].find((post) => post.id !== stored.postId)
  assert.ok(ordinaryPost)
  const unavailableVerifier = {
    check: async () => {
      throw new Error('mainnet RPC unavailable')
    },
  }
  const service = new PredictionService(repository, {} as PredictionAdapter, unavailableVerifier)
  const token = 'v'.repeat(43)
  await repository.putSession({
    hash: createHash('sha256').update(token).digest('hex'),
    wallet: predictor,
    expiresAt: Date.parse('2040-01-01T00:00:00.000Z'),
  })
  const { server } = createApp({
    repository,
    origin: 'https://clout.example',
    mode: 'demo',
    predictions: service,
    seeker: unavailableVerifier,
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Server did not listen.')
  const request = (path: string, method: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  try {
    const like = await request(`/v1/posts/${stored.postId}/likes`, 'POST')
    assert.equal(like.status, 503)
    const comment = await request(`/v1/posts/${stored.postId}/comments`, 'POST', {
      body: 'A qualifying comment',
    })
    assert.equal(comment.status, 503)
    assert.equal((await repository.likes(stored.postId, predictor)).count, 0)
    assert.deepEqual(await repository.listComments(stored.postId), [])
    assert.equal(repository.socialActions.length, 0)

    const ordinaryLike = await request(`/v1/posts/${ordinaryPost.id}/likes`, 'POST')
    assert.equal(ordinaryLike.status, 200)
    assert.equal(repository.socialActions.length, 1)
    assert.equal(repository.socialActions[0].verification, 'unavailable')
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})

test('verification outage rejects active-market trade builds before intent persistence', async () => {
  const repository = new MemoryRepository()
  const stored = market()
  repository.posts.get(stored.postId)!.creatorWallet = creator
  await repository.putPredictionMarket(stored)
  const ordinaryPost = [...repository.posts.values()].find((post) => post.id !== stored.postId)
  assert.ok(ordinaryPost)
  const unavailableVerifier = {
    check: async () => {
      throw new Error('mainnet RPC unavailable')
    },
  }
  const service = new PredictionService(repository, {} as PredictionAdapter, unavailableVerifier)
  let builds = 0
  const markets = {
    buildTrade: async ({ owner, quoteId }: { owner: string; quoteId: string }) => {
      builds++
      const postId = quoteId === 'active-quote' ? stored.postId : ordinaryPost.id
      return {
        owner,
        quoteId,
        transactionBase64: `transaction-${quoteId}`,
        messageBase64: `message-${quoteId}`,
        blockhash: 'blockhash',
        lastValidBlockHeight: 123,
        quote: { market: { postId } },
      } as BuiltTrade
    },
  } as MarketService
  const token = 't'.repeat(43)
  await repository.putSession({
    hash: createHash('sha256').update(token).digest('hex'),
    wallet: predictor,
    expiresAt: Date.parse('2040-01-01T00:00:00.000Z'),
  })
  const { server } = createApp({
    repository,
    origin: 'https://clout.example',
    mode: 'demo',
    markets,
    predictions: service,
    seeker: unavailableVerifier,
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Server did not listen.')
  const build = (quoteId: string) =>
    fetch(`http://127.0.0.1:${address.port}/v1/trades/build`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ quoteId }),
    })
  try {
    const rejected = await build('active-quote')
    assert.equal(rejected.status, 503)
    assert.equal(await repository.getIntent('active-quote'), null)
    assert.equal(repository.intents.size, 0)

    const ordinary = await build('ordinary-quote')
    assert.equal(ordinary.status, 201)
    assert.equal((await repository.getIntent('ordinary-quote'))?.envelope.identityVerification, 'unavailable')
    assert.equal(builds, 2)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})
