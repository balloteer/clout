import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Keypair } from '@solana/web3.js'
import { createApp } from '../src/app.js'
import { MemoryRepository } from '../src/memory.js'
import { buildPredictionEvidence } from '../src/prediction-evidence.js'
import { predictionKeypair } from '../src/prediction-adapter.js'
import {
  PredictionService,
  seekerIdentityHash,
  type PredictionAdapter,
  type PredictionTransactionEnvelope,
} from '../src/prediction-service.js'
import type { IndexedEvent, PredictionMarket, PredictionPosition, SocialAction } from '../src/domain.js'

const creator = Keypair.generate().publicKey.toBase58()
const caller = Keypair.generate().publicKey.toBase58()
const mint = Keypair.generate().publicKey.toBase58()
const eligibleWallet = Keypair.generate().publicKey.toBase58()
const eligibleMint = Keypair.generate().publicKey.toBase58()

test('prediction signer decoding preserves the keypair after clearing the decode buffer', () => {
  const expected = Keypair.generate()
  const decoded = predictionKeypair(Buffer.from(expected.secretKey).toString('base64'), 'TEST_SIGNER')
  assert.equal(decoded.publicKey.toBase58(), expected.publicKey.toBase58())
  assert.deepEqual(decoded.secretKey, expected.secretKey)
  assert.throws(() => predictionKeypair('not-base64', 'TEST_SIGNER'), /canonical base64/)
})

const market = (patch: Partial<PredictionMarket> = {}): PredictionMarket => ({
  id: 'call-1',
  postId: 'big-buck-bunny',
  onchainMarketId: '1',
  onchainAddress: '11111111111111111111111111111111',
  postHash: '11'.repeat(32),
  rulesHash: '22'.repeat(32),
  creatorWallet: creator,
  creatorSgtMint: 'creator-mint',
  creatorIdentityHash: seekerIdentityHash('creator-mint'),
  title: 'Will this hit 12 Momentum?',
  metric: 'momentum',
  target: 12,
  backingThreshold: '100',
  phase: 'open',
  predictionClosesAt: '2030-01-01T00:00:00.000Z',
  observationStartsAt: '2030-01-01T00:00:00.000Z',
  observationEndsAt: '2030-01-02T00:00:00.000Z',
  finalityGraceEndsAt: '2030-01-02T00:05:00.000Z',
  challengeEndsAt: null,
  yesStake: '100',
  noStake: '100',
  participantCount: 2,
  yesParticipants: 1,
  noParticipants: 1,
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
  ...patch,
})

test('post market lookup selects the newest successor and retains legacy history by ID', async () => {
  const repository = new MemoryRepository(false)
  const legacy = market({
    id: 'legacy-call',
    onchainMarketId: '1',
    predictionClosesAt: '2029-01-01T00:00:00.000Z',
  })
  const successor = market({ id: 'successor-call', onchainMarketId: '10' })
  await repository.putPredictionMarket(successor)
  await repository.putPredictionMarket(legacy)

  assert.equal((await repository.getPredictionMarketForPost(legacy.postId))?.id, successor.id)
  assert.deepEqual(
    (await repository.listPredictionMarketsForPosts([legacy.postId])).map(({ id }) => id),
    [successor.id],
  )
  assert.equal((await repository.getPredictionMarket(legacy.id))?.id, legacy.id)
})

test('mint-keyed moderation survives clearing and rebinding the wallet', async () => {
  const repository = new MemoryRepository(false)
  const verifiedAt = '2029-01-01T00:00:00.000Z'
  await repository.bindSeekerIdentity({
    wallet: creator,
    sgtMint: mint,
    verifiedAt,
    lastCheckedAt: verifiedAt,
    moderationBlocked: true,
  })
  await repository.clearSeekerIdentity(creator, '2029-01-02T00:00:00.000Z')
  const rebound = await repository.bindSeekerIdentity({
    wallet: caller,
    sgtMint: mint,
    verifiedAt: '2029-01-03T00:00:00.000Z',
    lastCheckedAt: '2029-01-03T00:00:00.000Z',
    moderationBlocked: false,
  })
  assert.equal(rebound.verifiedAt, verifiedAt)
  assert.equal(rebound.moderationBlocked, true)
  assert.equal((await repository.getSeekerIdentity(caller))?.moderationBlocked, true)
})

test('read views stop showing an open call as soon as its close time passes', async () => {
  const repository = new MemoryRepository(false)
  await repository.putPredictionMarket(market())
  const adapter = {} as PredictionAdapter
  const service = new PredictionService(
    repository,
    adapter,
    { check: async () => ({ hasSGT: true, mintAddress: mint }) },
    () => Date.parse('2030-01-01T00:00:00.000Z'),
  )
  assert.equal((await service.view('call-1')).phase, 'observing')
  assert.equal((await service.forPosts(['big-buck-bunny'])).get('big-buck-bunny')?.phase, 'observing')
})

test('prediction detail reports live eligible progress without publishing final evidence', async () => {
  const repository = new MemoryRepository(false)
  await repository.putPredictionMarket(market())
  repository.socialActions.push({
    sequence: '1',
    id: 'eligible-like',
    postId: 'big-buck-bunny',
    wallet: eligibleWallet,
    sgtMint: eligibleMint,
    kind: 'like',
    sourceId: null,
    bodyLength: null,
    policyVersion: 1,
    verification: 'verified',
    createdAt: '2030-01-01T00:05:00.000Z',
  })
  const service = new PredictionService(
    repository,
    {} as PredictionAdapter,
    { check: async () => ({ hasSGT: true, mintAddress: mint }) },
    () => Date.parse('2030-01-01T00:10:00.000Z'),
  )

  const view = await service.view('call-1')
  assert.equal(view.currentValue, 1)
  assert.equal(view.observedValue, null)
  assert.equal(await repository.getPredictionEvidence('call-1'), null)
})

test('demo markets use their frozen curator identity without rewriting catalog ownership', async () => {
  const repository = new MemoryRepository()
  const catalogCreator = repository.posts.get('big-buck-bunny')!.creatorWallet
  assert.notEqual(catalogCreator, creator)
  await repository.putPredictionMarket(market({ demo: true }))
  const envelope = (owner: string): PredictionTransactionEnvelope => ({
    transactionBase64: 'transaction',
    messageBase64: 'message',
    blockhash: 'blockhash',
    lastValidBlockHeight: 100,
    owner,
    cluster: 'devnet',
    simulation: { unitsConsumed: 1, slot: 1 },
    marketId: 'call-1',
    sgtMint: mint,
  })
  const adapter = {
    buildPrediction: async ({ owner }: { owner: string }) => envelope(owner),
  } as unknown as PredictionAdapter
  const service = new PredictionService(
    repository,
    adapter,
    { check: async () => ({ hasSGT: true, mintAddress: mint }) },
    () => Date.parse('2029-12-31T00:00:00.000Z'),
  )
  assert.equal((await service.buildPrediction('call-1', caller, 'yes', '25')).owner, caller)
  await assert.rejects(service.buildPrediction('call-1', creator, 'yes', '25'), /Creators cannot predict/)
  const sameIdentity = new PredictionService(
    repository,
    adapter,
    { check: async () => ({ hasSGT: true, mintAddress: 'creator-mint' }) },
    () => Date.parse('2029-12-31T00:00:00.000Z'),
  )
  await assert.rejects(
    sameIdentity.buildPrediction('call-1', eligibleWallet, 'no', '25'),
    /Creators cannot predict/,
  )

  await repository.putPredictionMarket(market({ id: 'non-demo', demo: false }))
  await assert.rejects(
    service.buildPrediction('non-demo', caller, 'yes', '25'),
    /frozen prediction creator does not match/,
  )
})

test('Momentum evidence is deterministic, uncapped and excludes creators, predictors, demos and unverified actions', () => {
  const activePosition: PredictionPosition = {
    marketId: 'call-1',
    wallet: caller,
    sgtMint: mint,
    side: 'yes',
    stake: '100',
    entryYesBps: 5000,
    claimable: '0',
    claimed: false,
  }
  const noPosition: PredictionPosition = {
    marketId: 'call-1',
    wallet: Keypair.generate().publicKey.toBase58(),
    sgtMint: Keypair.generate().publicKey.toBase58(),
    side: 'no',
    stake: '100',
    entryYesBps: 5000,
    claimable: '0',
    claimed: false,
  }
  const action = (
    id: string,
    wallet: string,
    sgtMint: string | null,
    kind: SocialAction['kind'],
    bodyLength: number | null = null,
  ): SocialAction => ({
    sequence: id,
    id,
    postId: 'big-buck-bunny',
    wallet,
    sgtMint,
    kind,
    sourceId: kind === 'comment' ? id : null,
    bodyLength,
    policyVersion: 1,
    verification: sgtMint ? 'verified' : 'ineligible',
    createdAt: `2030-01-01T00:00:0${id}.000Z`,
  })
  const actions = [
    action('1', eligibleWallet, eligibleMint, 'like'),
    action('2', eligibleWallet, eligibleMint, 'comment', 8),
    action('3', caller, mint, 'like'),
    action('4', creator, 'creator-mint', 'comment', 100),
    action('5', Keypair.generate().publicKey.toBase58(), null, 'like'),
    {
      ...action(
        '6',
        Keypair.generate().publicKey.toBase58(),
        Keypair.generate().publicKey.toBase58(),
        'like',
      ),
      policyVersion: 2,
    },
  ]
  const events: IndexedEvent[] = [
    {
      signature: 'eligible-buy',
      instructionPath: '0',
      slot: 1,
      wallet: eligibleWallet,
      postId: 'big-buck-bunny',
      kind: 'buy',
      baseAmount: '1',
      quoteAmount: '100',
      finality: 'finalized',
      observedAt: '2030-01-01T00:00:10.000Z',
      sgtMint: eligibleMint,
    },
    {
      signature: 'predictor-buy',
      instructionPath: '0',
      slot: 2,
      wallet: caller,
      postId: 'big-buck-bunny',
      kind: 'buy',
      baseAmount: '1',
      quoteAmount: '1000',
      finality: 'finalized',
      observedAt: '2030-01-01T00:00:11.000Z',
      sgtMint: mint,
    },
  ]
  const input = {
    market: market(),
    positions: [activePosition, noPosition],
    actions,
    events,
    coverageComplete: true,
  }
  const first = buildPredictionEvidence(input)
  const second = buildPredictionEvidence({
    ...input,
    actions: [...actions].reverse(),
    events: [...events].reverse(),
  })
  assert.equal(first.uniqueLikers, 1)
  assert.equal(first.uniqueCommenters, 1)
  assert.equal(first.qualifiedBackers, 1)
  assert.equal(first.observedValue, 12)
  assert.equal(first.outcome, 'yes')
  assert.equal(first.evidenceHash, second.evidenceHash)
  assert.equal(createHash('sha256').update(first.canonicalJson).digest('hex'), first.evidenceHash)
})

test('evidence voids incomplete or one-sided markets instead of choosing an outcome', () => {
  const result = buildPredictionEvidence({
    market: market({
      noStake: '0',
      participantCount: 0,
      yesParticipants: 0,
      noParticipants: 0,
    }),
    positions: [],
    actions: [],
    events: [],
    coverageComplete: false,
  })
  assert.equal(result.outcome, 'void')
  assert.deepEqual(result.voidReasons, [
    'EMPTY_NO_POOL',
    'INCOMPLETE_DATA_COVERAGE',
    'INSUFFICIENT_PARTICIPATION',
  ])
})

test('a relevant event awaiting finality voids resolution coverage', () => {
  const result = buildPredictionEvidence({
    market: market(),
    positions: [
      {
        marketId: 'call-1',
        wallet: caller,
        sgtMint: mint,
        side: 'yes',
        stake: '100',
        entryYesBps: 5000,
        claimable: '0',
        claimed: false,
      },
      {
        marketId: 'call-1',
        wallet: eligibleWallet,
        sgtMint: eligibleMint,
        side: 'no',
        stake: '100',
        entryYesBps: 5000,
        claimable: '0',
        claimed: false,
      },
    ],
    actions: [],
    coverageComplete: true,
    events: [
      {
        signature: 'pending-buy',
        instructionPath: '0',
        slot: 10,
        wallet: eligibleWallet,
        postId: 'big-buck-bunny',
        kind: 'buy',
        baseAmount: '1',
        quoteAmount: '100',
        finality: 'confirmed',
        observedAt: '2030-01-01T00:00:10.000Z',
        sgtMint: eligibleMint,
      },
    ],
  })
  assert.equal(result.coverageComplete, false)
  assert.equal(result.outcome, 'void')
  assert.ok(result.voidReasons.includes('INCOMPLETE_DATA_COVERAGE'))
})

test('a finalized trade built during an SGT verification outage voids coverage', () => {
  const result = buildPredictionEvidence({
    market: market(),
    positions: [
      {
        marketId: 'call-1',
        wallet: caller,
        sgtMint: mint,
        side: 'yes',
        stake: '100',
        entryYesBps: 5000,
        claimable: '0',
        claimed: false,
      },
      {
        marketId: 'call-1',
        wallet: eligibleWallet,
        sgtMint: eligibleMint,
        side: 'no',
        stake: '100',
        entryYesBps: 5000,
        claimable: '0',
        claimed: false,
      },
    ],
    actions: [],
    coverageComplete: true,
    events: [
      {
        signature: 'outage-buy',
        instructionPath: '0',
        slot: 11,
        wallet: eligibleWallet,
        postId: 'big-buck-bunny',
        kind: 'buy',
        baseAmount: '1',
        quoteAmount: '100',
        finality: 'finalized',
        observedAt: '2030-01-01T00:00:10.000Z',
        sgtMint: null,
        identityVerification: 'unavailable',
      },
    ],
  })
  assert.equal(result.coverageComplete, false)
  assert.ok(result.voidReasons.includes('INCOMPLETE_DATA_COVERAGE'))
})

test('a finalized event without authoritative block time stays visible as a coverage gap', () => {
  const result = buildPredictionEvidence({
    market: market(),
    positions: [
      {
        marketId: 'call-1',
        wallet: caller,
        sgtMint: mint,
        side: 'yes',
        stake: '100',
        entryYesBps: 5000,
        claimable: '0',
        claimed: false,
      },
      {
        marketId: 'call-1',
        wallet: eligibleWallet,
        sgtMint: eligibleMint,
        side: 'no',
        stake: '100',
        entryYesBps: 5000,
        claimable: '0',
        claimed: false,
      },
    ],
    actions: [],
    coverageComplete: true,
    events: [
      {
        signature: 'missing-time',
        instructionPath: '0',
        slot: 12,
        wallet: eligibleWallet,
        postId: 'big-buck-bunny',
        kind: 'buy',
        baseAmount: '1',
        quoteAmount: '100',
        finality: 'finalized',
        observedAt: null,
        sgtMint: eligibleMint,
        identityVerification: 'verified',
      },
    ],
  })
  assert.equal(result.coverageComplete, false)
  assert.ok(result.voidReasons.includes('INCOMPLETE_DATA_COVERAGE'))
})

test('prediction HTTP flow hydrates feed, registers signature before broadcast and enforces one SGT position', async () => {
  const repository = new MemoryRepository()
  repository.posts.get('big-buck-bunny')!.creatorWallet = creator
  await repository.putPredictionMarket(market())
  let builtInput: Parameters<PredictionAdapter['buildPrediction']>[0] | undefined
  let buildCount = 0
  const envelope = (owner: string): PredictionTransactionEnvelope => ({
    transactionBase64: 'transaction',
    messageBase64: 'message',
    blockhash: 'blockhash',
    lastValidBlockHeight: 100,
    owner,
    cluster: 'devnet',
    simulation: { unitsConsumed: 1, slot: 1 },
    marketId: 'call-1',
    sgtMint: mint,
  })
  const adapter: PredictionAdapter = {
    buildPrediction: async (input) => {
      buildCount++
      builtInput = input
      return envelope(input.owner)
    },
    buildClaim: async ({ owner }) => envelope(owner),
    hydrateForResolution: async (market) => ({ market, positions: [], coverageComplete: true }),
    reconcile: async ({ signature, transaction }) => ({
      status: 'confirmed',
      signature,
      slot: 9,
      market: market({ yesStake: transaction.amount!, participantCount: 1 }),
      position: {
        marketId: 'call-1',
        wallet: transaction.owner,
        sgtMint: transaction.sgtMint,
        side: transaction.side!,
        stake: transaction.amount!,
        entryYesBps: 5000,
        claimable: '0',
        claimed: false,
      },
    }),
  }
  const verifier = { check: async () => ({ hasSGT: true, mintAddress: mint }) }
  let now = Date.parse('2029-12-31T00:00:00.000Z')
  const predictions = new PredictionService(repository, adapter, verifier, () => now)
  const token = 'a'.repeat(43)
  await repository.putSession({
    hash: createHash('sha256').update(token).digest('hex'),
    wallet: caller,
    expiresAt: now + 60000,
  })
  const { server } = createApp({
    repository,
    origin: 'https://clout.example',
    mode: 'demo',
    predictions,
    seeker: verifier,
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Server did not listen.')
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init.headers },
    })
    return { status: response.status, data: (await response.json()) as any }
  }
  try {
    repository.getPredictionMarketForPost = async () => {
      throw new Error('Feed must use the bulk prediction lookup.')
    }
    const feed = await request('/v1/feed')
    assert.equal(feed.status, 200)
    assert.equal(
      feed.data.posts.find((post: { id: string }) => post.id === 'big-buck-bunny').prediction.id,
      'call-1',
    )
    const comment = await request('/v1/posts/big-buck-bunny/comments', {
      method: 'POST',
      body: JSON.stringify({ body: '  Ｈｅｌｌｏ   world  ' }),
    })
    assert.equal(comment.status, 201)
    assert.equal(comment.data.comments[0].body, 'Hello world')
    assert.equal(repository.socialActions.at(-1)?.bodyLength, 11)
    assert.equal(repository.socialActions.at(-1)?.sgtMint, mint)
    const built = await request('/v1/predictions/call-1/build', {
      method: 'POST',
      body: JSON.stringify({ side: 'yes', amount: '25' }),
    })
    assert.equal(built.status, 201)
    assert.equal(builtInput?.identityHash, seekerIdentityHash(mint))
    assert.equal(builtInput?.sgtMint, mint)
    const replay = await request('/v1/predictions/call-1/build', {
      method: 'POST',
      body: JSON.stringify({ side: 'yes', amount: '25' }),
    })
    assert.equal(replay.status, 201)
    assert.equal(replay.data.intentId, built.data.intentId)
    assert.equal(buildCount, 1)
    assert.equal(
      (
        await request('/v1/predictions/call-1/build', {
          method: 'POST',
          body: JSON.stringify({ side: 'yes', amount: '26' }),
        })
      ).status,
      409,
    )
    const signature = '1'.repeat(88)
    const registered = await request(`/v1/intents/${built.data.intentId}/signature`, {
      method: 'POST',
      body: JSON.stringify({ signature }),
    })
    assert.deepEqual(registered.data, { intentId: built.data.intentId, state: 'pending', signature })
    assert.equal(
      (
        await request(`/v1/intents/${built.data.intentId}/signature`, {
          method: 'POST',
          body: JSON.stringify({ signature: '2'.repeat(88) }),
        })
      ).status,
      409,
    )
    const settled = await request(`/v1/transactions/${built.data.intentId}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ signature }),
    })
    assert.equal(settled.status, 200)
    assert.equal((await request('/v1/predictions/call-1')).data.position.stake, '25')
    assert.equal(
      (
        await request('/v1/predictions/call-1/build', {
          method: 'POST',
          body: JSON.stringify({ side: 'yes', amount: '25' }),
        })
      ).status,
      409,
    )
    assert.equal((await request('/v1/predictions/portfolio')).data.active.length, 1)
    const evidence = buildPredictionEvidence({
      market: (await repository.getPredictionMarket('call-1'))!,
      positions: await repository.listPredictionPositions('call-1'),
      actions: await repository.listSocialActions('big-buck-bunny', '2030-01-02T00:00:00.000Z'),
      events: [],
      coverageComplete: false,
    })
    await repository.putPredictionEvidence(evidence)
    const evidenceResponse = await request('/v1/predictions/call-1/evidence')
    assert.equal(evidenceResponse.status, 200)
    assert.equal(evidenceResponse.data.evidenceHash, evidence.evidenceHash)
    assert.equal(evidenceResponse.data.canonicalJson, evidence.canonicalJson)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})

test('maintenance sends void evidence to void_market and trusts an authoritative auto-void finalization', async () => {
  const repository = new MemoryRepository()
  repository.posts.get('big-buck-bunny')!.creatorWallet = creator
  const observing = market({
    phase: 'observing',
    predictionClosesAt: '2029-01-01T00:00:00.000Z',
    observationStartsAt: '2029-01-01T00:00:00.000Z',
    observationEndsAt: '2029-01-02T00:00:00.000Z',
    finalityGraceEndsAt: '2029-01-02T00:05:00.000Z',
    evidenceComplete: false,
  })
  await repository.putPredictionMarket(observing)
  let voided = 0
  let proposed = 0
  let finalized = 0
  const adapter = {
    buildPrediction: async () => {
      throw new Error('unused')
    },
    buildClaim: async () => {
      throw new Error('unused')
    },
    reconcile: async () => {
      throw new Error('unused')
    },
    hydrateForResolution: async (current: PredictionMarket) => ({
      market: current,
      positions: [],
      coverageComplete: true,
    }),
    proposeResolution: async () => {
      proposed++
      throw new Error('Void evidence must not be proposed.')
    },
    voidMarket: async ({
      market: current,
      evidence,
    }: {
      market: PredictionMarket
      evidence: ReturnType<typeof buildPredictionEvidence>
    }) => {
      voided++
      return {
        ...current,
        phase: 'void' as const,
        outcome: 'void' as const,
        evidenceHash: evidence.evidenceHash,
        observedValue: evidence.observedValue,
      }
    },
    finalizeResolution: async (current: PredictionMarket) => {
      finalized++
      return { ...current, phase: 'void' as const, outcome: 'void' as const }
    },
  } as unknown as PredictionAdapter
  const service = new PredictionService(
    repository,
    adapter,
    { check: async () => ({ hasSGT: true, mintAddress: mint }) },
    () => Date.parse('2030-01-03T00:00:00.000Z'),
  )
  const first = await service.resolveDue()
  assert.deepEqual(first, { checked: 1, resolved: 1, failed: 0 })
  assert.equal(voided, 1)
  assert.equal(proposed, 0)
  assert.equal((await repository.getPredictionMarket('call-1'))?.phase, 'void')

  await repository.putPredictionMarket({
    ...observing,
    phase: 'proposed',
    outcome: 'yes',
    challengeEndsAt: '2029-01-03T00:00:00.000Z',
  })
  const second = await service.resolveDue()
  assert.deepEqual(second, { checked: 1, resolved: 1, failed: 0 })
  assert.equal(finalized, 1)
  assert.equal((await repository.getPredictionMarket('call-1'))?.phase, 'void')
})

test('resolution waits for pre-cutoff trades but ignores post-cutoff intents', async () => {
  const repository = new MemoryRepository()
  repository.posts.get('big-buck-bunny')!.creatorWallet = creator
  const observing = market({
    phase: 'observing',
    predictionClosesAt: '2029-01-01T00:00:00.000Z',
    observationStartsAt: '2029-01-01T00:00:00.000Z',
    observationEndsAt: '2029-01-02T00:00:00.000Z',
    finalityGraceEndsAt: '2029-01-02T00:05:00.000Z',
    evidenceComplete: false,
  })
  await repository.putPredictionMarket(observing)
  const intent = (id: string, createdAt: string) => ({
    id,
    wallet: caller,
    kind: 'trade' as const,
    postId: observing.postId,
    envelope: {},
    signature: null,
    state: 'prepared' as const,
    createdAt,
  })
  await repository.putIntent(intent('before-cutoff', '2029-01-01T12:00:00.000Z'))
  let voided = 0
  const adapter = {
    buildPrediction: async () => {
      throw new Error('unused')
    },
    buildClaim: async () => {
      throw new Error('unused')
    },
    reconcile: async () => {
      throw new Error('unused')
    },
    hydrateForResolution: async (current: PredictionMarket) => ({
      market: current,
      positions: [],
      coverageComplete: true,
    }),
    voidMarket: async ({
      market: current,
      evidence,
    }: Parameters<NonNullable<PredictionAdapter['voidMarket']>>[0]) => {
      voided++
      return {
        ...current,
        phase: 'void' as const,
        outcome: 'void' as const,
        evidenceHash: evidence.evidenceHash,
      }
    },
  } as PredictionAdapter
  const service = new PredictionService(
    repository,
    adapter,
    { check: async () => ({ hasSGT: true, mintAddress: mint }) },
    () => Date.parse('2030-01-03T00:00:00.000Z'),
  )
  assert.deepEqual(await service.resolveDue(), { checked: 1, resolved: 0, failed: 0 })
  assert.equal(await repository.getPredictionEvidence(observing.id), null)
  assert.equal(voided, 0)

  repository.intents.delete('before-cutoff')
  await repository.putIntent(intent('after-cutoff', '2029-01-03T00:00:00.000Z'))
  assert.deepEqual(await service.resolveDue(), { checked: 1, resolved: 1, failed: 0 })
  assert.ok(await repository.getPredictionEvidence(observing.id))
  assert.equal(voided, 1)
})

test('resolution retry reuses immutable evidence after an ambiguous settlement failure', async () => {
  const repository = new MemoryRepository()
  repository.posts.get('big-buck-bunny')!.creatorWallet = creator
  const observing = market({
    phase: 'observing',
    predictionClosesAt: '2029-01-01T00:00:00.000Z',
    observationStartsAt: '2029-01-01T00:00:00.000Z',
    observationEndsAt: '2029-01-02T00:00:00.000Z',
    finalityGraceEndsAt: '2029-01-02T00:05:00.000Z',
    evidenceComplete: true,
    yesParticipants: 0,
    noParticipants: 0,
  })
  await repository.putPredictionMarket(observing)
  const attemptedHashes: string[] = []
  let attempts = 0
  const adapter: PredictionAdapter = {
    buildPrediction: async () => {
      throw new Error('unused')
    },
    buildClaim: async () => {
      throw new Error('unused')
    },
    reconcile: async () => {
      throw new Error('unused')
    },
    hydrateForResolution: async (current) => ({ market: current, positions: [], coverageComplete: true }),
    voidMarket: async ({ market: current, evidence }) => {
      attemptedHashes.push(evidence.evidenceHash)
      if (attempts++ === 0) throw new Error('RPC response was lost after broadcast')
      return { ...current, phase: 'void', outcome: 'void', evidenceHash: evidence.evidenceHash }
    },
  }
  const service = new PredictionService(
    repository,
    adapter,
    { check: async () => ({ hasSGT: true, mintAddress: mint }) },
    () => Date.parse('2030-01-03T00:00:00.000Z'),
  )
  assert.deepEqual(await service.resolveDue(), { checked: 1, resolved: 0, failed: 1 })
  const persisted = await repository.getPredictionEvidence(observing.id)
  assert.ok(persisted)
  repository.socialActions.push({
    sequence: '99',
    id: 'late-local-write',
    postId: observing.postId,
    wallet: eligibleWallet,
    sgtMint: eligibleMint,
    kind: 'comment',
    sourceId: 'late-local-write',
    bodyLength: 20,
    policyVersion: 1,
    verification: 'verified',
    createdAt: '2029-01-01T12:00:00.000Z',
  })
  assert.deepEqual(await service.resolveDue(), { checked: 1, resolved: 1, failed: 0 })
  assert.deepEqual(attemptedHashes, [persisted.evidenceHash, persisted.evidenceHash])
})
