import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Keypair, PublicKey } from '@solana/web3.js'
import {
  CLOUT_PREDICTIONS_PROGRAM_ID,
  deriveMarket,
  derivePosition,
  type PredictionMarketAccount,
  type PredictionPositionAccount,
} from '@clout/predictions'
import {
  judgeDemoCaller,
  calibratePredictionTarget,
  predictionDemoPostIds,
  predictionFeedPostIds,
  predictionIdentityHash,
  predictionProjectionId,
  sourcePostPublisher,
  sourcePublisherWalletIdentity,
} from '../../../packages/predictions/scripts/bootstrap-plan.js'
import {
  importPredictionProjection,
  parsePredictionProjection,
  verifyPredictionProjectionOnchain,
  type PredictionProjection,
} from '../src/prediction-projection.js'
import type { Post, PredictionMarket, PredictionPosition } from '../src/domain.js'

const posts = predictionDemoPostIds
const mint = Keypair.generate().publicKey
const wallets = Array.from({ length: 4 }, () => Keypair.generate().publicKey)

test('successor projections preserve original IDs and namespace later on-chain markets', () => {
  assert.equal(
    predictionProjectionId(predictionDemoPostIds[0], '6'),
    `prediction-${predictionDemoPostIds[0]}`,
  )
  assert.equal(
    predictionProjectionId(predictionFeedPostIds[3], '10'),
    `prediction-${predictionFeedPostIds[3]}-market-10`,
  )
  assert.notEqual(
    predictionProjectionId(predictionFeedPostIds[3], '10'),
    `prediction-${predictionFeedPostIds[3]}`,
  )
})

function fixture() {
  const chainMarkets = new Map<string, PredictionMarketAccount>()
  const chainPositions = new Map<string, PredictionPositionAccount[]>()
  const projectedMarkets = posts.map((postId, index) => {
    const onchainAddress = deriveMarket(String(index)).toBase58()
    const predictionClose = 2_000 + index * 1_000
    const observationEnd = predictionClose + 100
    const yesStake = '43000000'
    const noStake = '53000000'
    const metric = ['momentum', 'uniqueLikers', 'uniqueCommenters'][
      index
    ] as PredictionMarketAccount['metric']
    const postHash = String(index + 1).repeat(64)
    const calibration = calibratePredictionTarget({
      postId,
      metric,
      observationSeconds: observationEnd - predictionClose,
      baseline: {
        source: 'projection-fixture',
        windowSeconds: 100,
        eligibleAudience: 24,
        uniqueLikers: 8,
        uniqueCommenters: 4,
        qualifiedBackers: 2,
      },
    })
    const rules = {
      version: 1 as const,
      metric,
      target: calibration.target,
      backingThreshold: index === 0 ? 10 : 0,
      predictionClose,
      observationStart: predictionClose,
      observationEnd,
      finalityGraceSeconds: 10,
      challengeDelaySeconds: 10,
      stakeMin: '5000000',
      stakeCap: '100000000',
      minParticipantsPerSide: 2,
      policyVersion: 1,
      queryVersion: 'clout-prediction-v1',
      targetCalibration: calibration,
    }
    const rulesHash = createHash('sha256').update(JSON.stringify(rules)).digest('hex')
    const market: PredictionMarketAccount = {
      address: onchainAddress,
      version: 1,
      config: Keypair.generate().publicKey.toBase58(),
      marketId: String(index),
      creatorWallet: sourcePostPublisher.wallet,
      creatorIdentityHash: predictionIdentityHash(sourcePublisherWalletIdentity),
      postHash,
      rulesHash,
      metric,
      target: String(calibration.target),
      backingThreshold: index === 0 ? '10000000' : '0',
      predictionClose: String(predictionClose),
      observationStart: String(predictionClose),
      observationEnd: String(observationEnd),
      finalityGraceSeconds: 10,
      challengeDelaySeconds: 10,
      stakeMin: '5000000',
      stakeCap: '100000000',
      minParticipantsPerSide: 2,
      resolver: Keypair.generate().publicKey.toBase58(),
      totalYes: yesStake,
      totalNo: noStake,
      participantsYes: 2,
      participantsNo: 2,
      proposedValue: '0',
      proposedAt: '0',
      evidenceHash: '0'.repeat(64),
      state: 'open',
      outcome: 'undecided',
      winningStakeClaimed: '0',
      payoutClaimed: '0',
      bump: 1,
      vaultBump: 2,
      vaultAuthorityBump: 3,
    }
    chainMarkets.set(onchainAddress, market)
    const amounts = ['25000000', '18000000', '22000000', '31000000']
    const positions = wallets.map((wallet, walletIndex): PredictionPositionAccount => {
      const sgtMint = `demo-liquidity:${wallet.toBase58()}`
      const identityHash = predictionIdentityHash(sgtMint)
      return {
        address: derivePosition(onchainAddress, identityHash).toBase58(),
        market: onchainAddress,
        owner: wallet.toBase58(),
        identityHash,
        side: walletIndex < 2 ? 'yes' : 'no',
        stake: amounts[walletIndex],
        claimed: false,
        entryYesBps: 5_000 + walletIndex,
        bump: 1,
      }
    })
    chainPositions.set(onchainAddress, positions)
    return {
      id: `prediction-${postId}`,
      postId,
      onchainMarketId: String(index),
      onchainAddress,
      postHash,
      rulesHash,
      rules,
      creatorWallet: sourcePostPublisher.wallet,
      creatorSgtMint: sourcePublisherWalletIdentity,
      creatorIdentityHash: predictionIdentityHash(sourcePublisherWalletIdentity),
      demoCaller: judgeDemoCaller,
      sourcePostPublisher,
      title: `Question ${index + 1}`,
      metric: metric.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
      target: calibration.target,
      backingThreshold: market.backingThreshold,
      phase: 'open',
      predictionClosesAt: new Date(predictionClose * 1_000).toISOString(),
      observationStartsAt: new Date(predictionClose * 1_000).toISOString(),
      observationEndsAt: new Date(observationEnd * 1_000).toISOString(),
      finalityGraceEndsAt: new Date((observationEnd + 10) * 1_000).toISOString(),
      challengeEndsAt: null,
      yesStake,
      noStake,
      participantCount: 4,
      yesParticipants: 2,
      noParticipants: 2,
      minParticipantsPerSide: 2,
      minStake: '5000000',
      maxStake: '100000000',
      quoteDecimals: 6,
      demo: true,
      outcome: null,
      observedValue: null,
      evidenceHash: null,
      evidenceComplete: true,
      postRemoved: false,
      policyVersion: 1,
      queryVersion: 'clout-prediction-v1',
    }
  })
  const projectedPositions = projectedMarkets.flatMap((market) =>
    chainPositions.get(market.onchainAddress)!.map((position) => ({
      marketId: market.id,
      wallet: position.owner,
      sgtMint: `demo-liquidity:${position.owner}`,
      side: position.side,
      stake: position.stake,
      entryYesBps: position.entryYesBps,
      claimable: '0',
      claimed: false,
      demo: true,
    })),
  )
  const raw = {
    version: 1,
    cluster: 'devnet',
    programId: CLOUT_PREDICTIONS_PROGRAM_ID.toBase58(),
    skrMint: mint.toBase58(),
    generatedAt: '2026-12-08T00:00:00.000Z',
    markets: projectedMarkets,
    positions: projectedPositions,
  }
  const projection = parsePredictionProjection(raw)
  const client = {
    programId: CLOUT_PREDICTIONS_PROGRAM_ID,
    skrMint: mint,
    readSkrMintDecimals: async () => 6,
    readMarket: async (address: string) => chainMarkets.get(address)!,
    listPositionsByMarket: async (address: string) => chainPositions.get(address)!,
    readPosition: async ({ market, identityHash }: { market: string; identityHash: string }) =>
      chainPositions.get(market)!.find((position) => position.identityHash === identityHash) ?? null,
  }
  return { projection, client, chainMarkets, chainPositions }
}

class Repository {
  markets = new Map<string, PredictionMarket>()
  positions = new Map<string, PredictionPosition>()
  writes = 0
  async getPost(id: string) {
    return { id, demo: true, creatorWallet: sourcePostPublisher.wallet } as Post
  }
  async putPredictionMarket(market: PredictionMarket) {
    this.writes++
    this.markets.set(market.id, structuredClone(market))
  }
  async getPredictionMarket(id: string) {
    return this.markets.get(id) ?? null
  }
  async putPredictionPosition(position: PredictionPosition) {
    this.writes++
    this.positions.set(`${position.marketId}:${position.sgtMint}`, structuredClone(position))
  }
  async getPredictionPositionForIdentity(id: string, sgtMint: string) {
    return this.positions.get(`${id}:${sgtMint}`) ?? null
  }
}

test('projection is validated against every finalized market and position before idempotent import', async () => {
  const { projection, client } = fixture()
  await verifyPredictionProjectionOnchain(projection, client)
  const repository = new Repository()
  await importPredictionProjection(projection, repository, 'dry-run')
  assert.equal(repository.writes, 0)
  await importPredictionProjection(projection, repository, 'apply')
  await importPredictionProjection(projection, repository, 'apply')
  await importPredictionProjection(projection, repository, 'verify')
  assert.equal(repository.markets.size, 3)
  assert.equal(repository.positions.size, 12)
})

test('projection preserves real callers beyond the exact demo-liquidity positions', () => {
  const { projection } = fixture()
  const parsed = parsePredictionProjection({
    ...projection,
    markets: projection.markets.map((market, index) =>
      index
        ? market
        : {
            ...market,
            participantCount: market.participantCount + 1,
            yesParticipants: market.yesParticipants + 1,
          },
    ),
  })
  assert.equal(parsed.markets[0].participantCount, 5)
  assert.equal(parsed.positions.filter((position) => position.marketId === parsed.markets[0].id).length, 4)
})

test('onchain verification accepts real callers without projecting them as demo liquidity', async () => {
  const { projection, client, chainMarkets, chainPositions } = fixture()
  const first = projection.markets[0]
  const realIdentity = predictionIdentityHash('real-seeker-identity')
  const realWallet = Keypair.generate().publicKey.toBase58()
  chainMarkets.set(first.onchainAddress, {
    ...chainMarkets.get(first.onchainAddress)!,
    totalYes: '48000000',
    participantsYes: 3,
  })
  chainPositions.get(first.onchainAddress)!.push({
    address: derivePosition(first.onchainAddress, realIdentity).toBase58(),
    market: first.onchainAddress,
    owner: realWallet,
    identityHash: realIdentity,
    side: 'yes',
    stake: '5000000',
    claimed: false,
    entryYesBps: 4_479,
    bump: 1,
  })
  const withCaller = parsePredictionProjection({
    ...projection,
    markets: projection.markets.map((market, index) =>
      index
        ? market
        : {
            ...market,
            yesStake: '48000000',
            participantCount: 5,
            yesParticipants: 3,
          },
    ),
  })
  await verifyPredictionProjectionOnchain(withCaller, client)
})

test('projection rejects creator substitution and onchain position drift', async () => {
  const { projection, client } = fixture()
  assert.throws(
    () =>
      parsePredictionProjection({
        ...projection,
        markets: projection.markets.map((market, index) =>
          index ? market : { ...market, creatorWallet: judgeDemoCaller.wallet },
        ),
      }),
    /immutable demo metadata/,
  )
  const first = projection.positions[0]
  const original = client.readPosition
  client.readPosition = async (input) => {
    const position = await original(input)
    return position?.owner === first.wallet ? { ...position, stake: '1' } : position
  }
  await assert.rejects(verifyPredictionProjectionOnchain(projection, client), /differs from finalized/)
})
