/** Idempotent devnet bootstrap for every active feed post. Default mode is read-only verify. */
import { createHash } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Connection, Keypair, PublicKey, Transaction, type FetchFn } from '@solana/web3.js'
import { TOKEN_PROGRAM_ID, getAccount, getAssociatedTokenAddressSync } from '@solana/spl-token'
import bs58 from 'bs58'
import {
  CLOUT_PREDICTIONS_PROGRAM_ID,
  PredictionClient,
  PredictionCodecError,
  deriveMarket,
  deriveVault,
  type CreatePredictionMarketArgs,
  type PredictionMarketAccount,
  type PredictionMetric,
  type PredictionSide,
  type PredictionTransactionEnvelope,
} from '../src/index.js'
import {
  bootstrapTimeline,
  calibratePredictionTarget,
  judgeDemoCaller,
  predictionIdentityHash,
  predictionDemoPostIds,
  predictionFeedPostIds,
  predictionProjectionId,
  predictionQuestion,
  shouldInitializeMissingConfig,
  sourcePostPublisher,
  sourcePublisherWalletIdentity,
} from './bootstrap-plan.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
// Keep the immutable legacy markets and their user positions intact. Successor
// markets use a separate journal so reruns can never overwrite signed history.
const directory = resolve(root, '.tooling/devnet/predictions-successor')
const mode = process.argv[2] ?? 'verify'
if (!['run', 'verify'].includes(mode) || process.argv.length > 3) throw new Error('Use run or verify.')

const originalBootstrapPosts = [
  {
    postId: predictionDemoPostIds[0],
    metric: 'momentum' as const,
    backingThreshold: 10,
    baseline: {
      source: 'clout-reviewed-seed-cohort-2026-12-08',
      windowSeconds: 2 * 24 * 60 * 60,
      eligibleAudience: 24,
      uniqueLikers: 8,
      uniqueCommenters: 3,
      qualifiedBackers: 3,
    },
  },
  {
    postId: predictionDemoPostIds[1],
    metric: 'uniqueLikers' as const,
    backingThreshold: 0,
    baseline: {
      source: 'clout-reviewed-seed-cohort-2026-12-08',
      windowSeconds: 4 * 60 * 60,
      eligibleAudience: 24,
      uniqueLikers: 9,
      uniqueCommenters: 3,
      qualifiedBackers: 2,
    },
  },
  {
    postId: predictionDemoPostIds[2],
    metric: 'uniqueCommenters' as const,
    backingThreshold: 0,
    baseline: {
      source: 'clout-reviewed-seed-cohort-2026-12-08',
      windowSeconds: 20 * 60,
      eligibleAudience: 24,
      uniqueLikers: 7,
      uniqueCommenters: 4,
      qualifiedBackers: 2,
    },
  },
] as const
const coverageMetrics = ['qualifiedBackers', 'momentum', 'uniqueLikers', 'uniqueCommenters'] as const
const coverageBootstrapPosts = predictionFeedPostIds
  .slice(predictionDemoPostIds.length)
  .map((postId, index) => {
    const metric = coverageMetrics[index % coverageMetrics.length]
    const eligibleAudience = 24 + (index % 7)
    return {
      postId,
      metric,
      backingThreshold: metric === 'momentum' || metric === 'qualifiedBackers' ? 10 : 0,
      baseline: {
        source: 'clout-reviewed-seed-cohort-2026-12-08',
        windowSeconds: [2 * 60 * 60, 2 * 24 * 60 * 60, 4 * 60 * 60, 20 * 60][index % 4],
        eligibleAudience,
        uniqueLikers: Math.min(eligibleAudience, 7 + (index % 5)),
        uniqueCommenters: Math.min(eligibleAudience, 2 + (index % 4)),
        qualifiedBackers: Math.min(eligibleAudience, 2 + (index % 3)),
      },
    }
  })
const bootstrapPosts = [...originalBootstrapPosts, ...coverageBootstrapPosts]
const posts = bootstrapPosts.map((post, index) => {
  const timeline = bootstrapTimeline(0, index)
  const calibration = calibratePredictionTarget({
    postId: post.postId,
    metric: post.metric,
    observationSeconds: timeline.observationSeconds,
    baseline: post.baseline,
  })
  return {
    ...post,
    target: calibration.target,
    title: predictionQuestion(post.metric, calibration.target),
    calibration,
  }
})
const originalStakePlan = [
  [25, 18, 22, 31],
  [15, 35, 28, 20],
  [40, 12, 17, 29],
] as const
const sides: readonly PredictionSide[] = ['yes', 'yes', 'no', 'no']

function liquidityPlan(marketIndex: number) {
  if (marketIndex < originalStakePlan.length)
    return originalStakePlan[marketIndex].map((amount, walletIndex) => ({
      amount,
      side: sides[walletIndex],
      walletIndex,
    }))
  return [
    { amount: 5, side: 'yes' as const, walletIndex: marketIndex % 2 },
    { amount: 5, side: 'no' as const, walletIndex: 3 },
  ]
}
const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
const rpcUrl = requiredEnv('SOLANA_DEVNET_RPC_URL')
const mint = new PublicKey(requiredEnv('SKR_DEVNET_MINT'))
const programId = new PublicKey(process.env.PREDICTION_PROGRAM_ID ?? CLOUT_PREDICTIONS_PROGRAM_ID)
const rpcPaceMs = Number(process.env.PREDICTION_BOOTSTRAP_RPC_PACE_MS ?? 1_250)
if (!Number.isInteger(rpcPaceMs) || rpcPaceMs < 0 || rpcPaceMs > 10_000)
  throw new Error('PREDICTION_BOOTSTRAP_RPC_PACE_MS must be 0-10000.')
const directFetch = globalThis.fetch
let fetchQueue = Promise.resolve()
let previousRequestAt = 0
const pacedFetch: FetchFn = async (input, init) => {
  const ready = fetchQueue.then(async () => {
    const wait = Math.max(0, previousRequestAt + rpcPaceMs - Date.now())
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    previousRequestAt = Date.now()
  })
  fetchQueue = ready.catch(() => undefined)
  await ready
  return directFetch(input, init)
}
const connection = new Connection(rpcUrl, {
  commitment: 'confirmed',
  fetch: pacedFetch,
  disableRetryOnRateLimit: true,
  confirmTransactionInitialTimeout: 60_000,
})
const client = new PredictionClient({
  cluster: 'devnet',
  rpcUrl,
  skrMint: mint.toBase58(),
  programId: programId.toBase58(),
  rpcTimeoutMs: 60_000,
  fetch: pacedFetch,
})

type PlanMarket = {
  postId: string
  title: string
  metric: PredictionMetric
  target: number
  backingThreshold: string
  marketId: string
  address: string
  creatorSgtMint: string | null
  /** Absent only on the already-deployed legacy demo manifest. */
  calibration?: (typeof posts)[number]['calibration']
  rules: {
    version: 1
    metric: (typeof posts)[number]['metric']
    target: number
    backingThreshold: number
    predictionClose: number
    observationStart: number
    observationEnd: number
    finalityGraceSeconds: number
    challengeDelaySeconds: number
    stakeMin: string
    stakeCap: string
    minParticipantsPerSide: number
    policyVersion: number
    queryVersion: 'clout-prediction-v1'
    targetCalibration: (typeof posts)[number]['calibration']
  }
  args: CreatePredictionMarketArgs
}
type Manifest = {
  version: 1
  cluster: 'devnet'
  genesisHash: string
  programId: string
  skrMint: string
  quoteDecimals: number
  admin: string
  resolver: string
  gatekeeper: string
  createdAt: string
  markets: PlanMarket[]
}
type Journal = {
  signature: string
  signedBase64: string
  envelope: PredictionTransactionEnvelope
  finalized: boolean
}

function requiredEnv(name: string) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required.`)
  return value
}

function signer(name: string) {
  const bytes = Buffer.from(requiredEnv(name), 'base64')
  if (bytes.length !== 64) throw new Error(`${name} must be a canonical base64 Solana keypair.`)
  return Keypair.fromSecretKey(bytes)
}

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function secondsIso(value: string | number) {
  return new Date(Number(value) * 1_000).toISOString()
}

async function load<T>(name: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(resolve(directory, name), 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function save(name: string, value: unknown) {
  const path = resolve(directory, name)
  const handle = await open(`${path}.tmp`, 'w', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(`${path}.tmp`, path)
  await chmod(path, 0o600)
}

async function guard() {
  if (new URL(rpcUrl).protocol !== 'https:') throw new Error('An HTTPS devnet RPC is required.')
  if ((await connection.getGenesisHash()) !== DEVNET_GENESIS_HASH) throw new Error('Devnet genesis mismatch.')
  if (!programId.equals(CLOUT_PREDICTIONS_PROGRAM_ID))
    throw new Error('PREDICTION_PROGRAM_ID does not match the reviewed Clout program ID.')
}

async function demoWallets() {
  return Promise.all(
    [1, 2, 3, 4].map(async (index) => {
      const encoded = JSON.parse(
        await readFile(resolve(root, `.tooling/devnet/demo-activity/wallet-${index}.json`), 'utf8'),
      ) as number[]
      return Keypair.fromSecretKey(Uint8Array.from(encoded))
    }),
  )
}

async function submitPersisted(name: string, envelope: PredictionTransactionEnvelope, signers: Keypair[]) {
  let journal = await load<Journal>(`${name}.json`)
  if (!journal) {
    const transaction = Transaction.from(Buffer.from(envelope.transactionBase64, 'base64'))
    if (transaction.serializeMessage().toString('base64') !== envelope.messageBase64)
      throw new Error(`${name}: builder envelope message mismatch.`)
    transaction.partialSign(...signers)
    for (const expected of signers) {
      if (
        !transaction.signatures.some(
          ({ publicKey, signature }) => publicKey.equals(expected.publicKey) && signature,
        )
      )
        throw new Error(`${name}: missing expected signature ${expected.publicKey.toBase58()}.`)
    }
    if (!transaction.verifySignatures()) throw new Error(`${name}: transaction is not fully signed.`)
    if (!transaction.signature) throw new Error(`${name}: missing payer signature.`)
    journal = {
      signature: bs58.encode(transaction.signature),
      signedBase64: transaction.serialize().toString('base64'),
      envelope,
      finalized: false,
    }
    await save(`${name}.json`, journal)
  }
  const persisted = Transaction.from(Buffer.from(journal.signedBase64, 'base64'))
  if (
    !persisted.verifySignatures() ||
    persisted.serializeMessage().toString('base64') !== journal.envelope.messageBase64 ||
    !persisted.signature ||
    bs58.encode(persisted.signature) !== journal.signature
  )
    throw new Error(`${name}: persisted transaction binding is invalid.`)
  const status = (
    await connection.getSignatureStatuses([journal.signature], { searchTransactionHistory: true })
  ).value[0]
  if (status?.err) throw new Error(`${name}: persisted transaction failed and requires review.`)
  if (status?.confirmationStatus !== 'finalized') {
    if (!status && (await connection.getBlockHeight('finalized')) > journal.envelope.lastValidBlockHeight)
      throw new Error(
        `${name}: unknown expired transaction; retain its journal and investigate before rebuilding.`,
      )
    const returned = await connection.sendRawTransaction(Buffer.from(journal.signedBase64, 'base64'), {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
      maxRetries: 3,
    })
    if (returned !== journal.signature) throw new Error(`${name}: RPC returned a different signature.`)
    const result = await connection.confirmTransaction(
      {
        signature: journal.signature,
        blockhash: journal.envelope.blockhash,
        lastValidBlockHeight: journal.envelope.lastValidBlockHeight,
      },
      'finalized',
    )
    if (result.value.err) throw new Error(`${name}: finalized transaction failed.`)
  }
  const reconciliation = await client.reconcile({
    signature: journal.signature,
    transaction: journal.envelope,
  })
  if (reconciliation.status !== 'confirmed') throw new Error(`${name}: exact transaction did not reconcile.`)
  if (!journal.finalized) {
    journal.finalized = true
    await save(`${name}.json`, journal)
  }
  return journal.signature
}

function assertMarket(actual: PredictionMarketAccount, expected: PlanMarket) {
  const args = expected.args
  const exact =
    actual.address === expected.address &&
    actual.marketId === expected.marketId &&
    actual.creatorWallet === args.creatorWallet &&
    actual.creatorIdentityHash === args.creatorIdentityHash &&
    actual.postHash === args.postHash &&
    actual.rulesHash === args.rulesHash &&
    actual.metric === args.metric &&
    actual.target === args.target &&
    actual.backingThreshold === args.backingThreshold &&
    actual.predictionClose === args.predictionClose &&
    actual.observationStart === args.observationStart &&
    actual.observationEnd === args.observationEnd &&
    actual.finalityGraceSeconds === args.finalityGraceSeconds &&
    actual.challengeDelaySeconds === args.challengeDelaySeconds &&
    actual.stakeMin === args.stakeMin &&
    actual.stakeCap === args.stakeCap &&
    actual.minParticipantsPerSide === args.minParticipantsPerSide
  if (!exact) throw new Error(`${expected.postId}: onchain frozen market does not match the manifest.`)
}

function planMarkets(
  plannedPosts: typeof posts,
  marketCounter: string,
  quoteDecimals: number,
  now: number,
  indexOffset = 0,
) {
  const scale = 10n ** BigInt(quoteDecimals)
  const base = BigInt(marketCounter)
  return plannedPosts.map((post, localIndex): PlanMarket => {
    const index = indexOffset + localIndex
    const marketId = (base + BigInt(localIndex)).toString()
    const creator = sourcePostPublisher
    const creatorSgtMint = sourcePublisherWalletIdentity
    const timeline = bootstrapTimeline(now, index)
    const rules = {
      version: 1,
      metric: post.metric,
      target: post.target,
      backingThreshold: post.backingThreshold,
      predictionClose: timeline.close,
      observationStart: timeline.close,
      observationEnd: timeline.close + timeline.observationSeconds,
      finalityGraceSeconds: timeline.grace,
      challengeDelaySeconds: timeline.challenge,
      stakeMin: (5n * scale).toString(),
      stakeCap: (100n * scale).toString(),
      minParticipantsPerSide: index < predictionDemoPostIds.length ? 2 : 1,
      policyVersion: 1,
      queryVersion: 'clout-prediction-v1',
      targetCalibration: post.calibration,
    }
    return {
      postId: post.postId,
      title: post.title,
      metric: post.metric,
      target: post.target,
      backingThreshold: String(BigInt(post.backingThreshold) * scale),
      marketId,
      address: deriveMarket(marketId, programId).toBase58(),
      creatorSgtMint,
      calibration: post.calibration,
      rules,
      args: {
        creatorWallet: creator.wallet,
        creatorIdentityHash: predictionIdentityHash(creatorSgtMint),
        postHash: sha256(`clout:post:v1\0${post.postId}`),
        rulesHash: sha256(JSON.stringify(rules)),
        metric: post.metric,
        target: String(post.target),
        backingThreshold: String(BigInt(post.backingThreshold) * scale),
        predictionClose: String(timeline.close),
        observationStart: String(timeline.close),
        observationEnd: String(timeline.close + timeline.observationSeconds),
        finalityGraceSeconds: timeline.grace,
        challengeDelaySeconds: timeline.challenge,
        stakeMin: (5n * scale).toString(),
        stakeCap: (100n * scale).toString(),
        minParticipantsPerSide: index < predictionDemoPostIds.length ? 2 : 1,
      },
    }
  })
}

async function createManifest(
  admin: Keypair,
  resolver: Keypair,
  gatekeeper: Keypair,
  marketCounter: string,
  quoteDecimals: number,
) {
  const now = Math.floor(Date.now() / 1_000)
  const markets = planMarkets(posts, marketCounter, quoteDecimals, now)
  const manifest: Manifest = {
    version: 1,
    cluster: 'devnet',
    genesisHash: DEVNET_GENESIS_HASH,
    programId: programId.toBase58(),
    skrMint: mint.toBase58(),
    quoteDecimals,
    admin: admin.publicKey.toBase58(),
    resolver: resolver.publicKey.toBase58(),
    gatekeeper: gatekeeper.publicKey.toBase58(),
    createdAt: new Date().toISOString(),
    markets,
  }
  await save('manifest.json', manifest)
  return manifest
}

async function extendManifest(manifest: Manifest, marketCounter: string) {
  if (manifest.markets.length > posts.length)
    throw new Error('Persisted bootstrap manifest has more markets than the reviewed feed plan.')
  for (const [index, market] of manifest.markets.entries()) {
    if (market.postId !== posts[index]?.postId)
      throw new Error(`Persisted market ${index} does not match the reviewed feed order.`)
  }
  if (manifest.markets.length === posts.length) return manifest
  if (mode !== 'run')
    throw new Error(
      'Prediction coverage is incomplete. Run mode is required to append reviewed feed markets.',
    )
  const nextId = BigInt(marketCounter)
  const lastId = manifest.markets.at(-1)?.marketId
  if (lastId !== undefined && nextId !== BigInt(lastId) + 1n)
    throw new Error('The live market counter cannot safely extend the persisted manifest.')
  const missing = posts.slice(manifest.markets.length)
  const appended = planMarkets(
    missing,
    nextId.toString(),
    manifest.quoteDecimals,
    Math.floor(Date.now() / 1_000),
    manifest.markets.length,
  )
  const extended = { ...manifest, markets: [...manifest.markets, ...appended] }
  await save('manifest.json', extended)
  return extended
}

async function verifyAndProject(manifest: Manifest, wallets: Keypair[]) {
  const positions = []
  const markets = []
  for (const [marketIndex, planned] of manifest.markets.entries()) {
    const projectionId = predictionProjectionId(planned.postId, planned.marketId)
    const market = await client.readMarket(planned.address, 'finalized')
    assertMarket(market, planned)
    const vault = await getAccount(
      connection,
      deriveVault(planned.address, programId),
      'finalized',
      TOKEN_PROGRAM_ID,
    )
    if (vault.amount !== BigInt(market.totalYes) + BigInt(market.totalNo))
      throw new Error(`${planned.postId}: vault balance does not match market totals.`)
    for (const { walletIndex, side, amount: plannedAmount } of liquidityPlan(marketIndex)) {
      const wallet = wallets[walletIndex]
      if (!wallet) throw new Error(`${planned.postId}: demo wallet ${walletIndex + 1} is missing.`)
      const demoIdentity = `demo-liquidity:${wallet.publicKey.toBase58()}`
      const position = await client.readPosition({
        market: planned.address,
        identityHash: predictionIdentityHash(demoIdentity),
        commitment: 'finalized',
      })
      if (
        !position ||
        position.owner !== wallet.publicKey.toBase58() ||
        position.side !== side ||
        position.stake !== String(BigInt(plannedAmount) * 10n ** BigInt(manifest.quoteDecimals))
      )
        throw new Error(`${planned.postId}: demo position ${walletIndex + 1} is missing or invalid.`)
      positions.push({
        marketId: projectionId,
        wallet: position.owner,
        sgtMint: demoIdentity,
        side: position.side,
        stake: position.stake,
        entryYesBps: position.entryYesBps,
        claimable: '0',
        claimed: position.claimed,
        demo: true,
      })
    }
    markets.push({
      id: projectionId,
      postId: planned.postId,
      onchainMarketId: planned.marketId,
      onchainAddress: planned.address,
      postHash: market.postHash,
      rulesHash: market.rulesHash,
      rules: planned.rules,
      creatorWallet: market.creatorWallet,
      creatorSgtMint: planned.creatorSgtMint,
      creatorIdentityHash: market.creatorIdentityHash,
      demoCaller: judgeDemoCaller,
      sourcePostPublisher,
      title: planned.title,
      metric: market.metric.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
      target: Number(market.target),
      backingThreshold: market.backingThreshold,
      phase: 'open',
      predictionClosesAt: secondsIso(market.predictionClose),
      observationStartsAt: secondsIso(market.observationStart),
      observationEndsAt: secondsIso(market.observationEnd),
      finalityGraceEndsAt: secondsIso(BigInt(market.observationEnd) + BigInt(market.finalityGraceSeconds)),
      challengeEndsAt: null,
      yesStake: market.totalYes,
      noStake: market.totalNo,
      participantCount: market.participantsYes + market.participantsNo,
      yesParticipants: market.participantsYes,
      noParticipants: market.participantsNo,
      minParticipantsPerSide: market.minParticipantsPerSide,
      minStake: market.stakeMin,
      maxStake: market.stakeCap,
      quoteDecimals: manifest.quoteDecimals,
      demo: true,
      outcome: null,
      observedValue: null,
      evidenceHash: null,
      evidenceComplete: true,
      postRemoved: false,
      policyVersion: 1,
      queryVersion: 'clout-prediction-v1',
    })
  }
  const projection = {
    version: 1,
    cluster: 'devnet',
    programId: manifest.programId,
    skrMint: manifest.skrMint,
    generatedAt: new Date().toISOString(),
    markets,
    positions,
  }
  await save('db-projection.json', projection)
  return projection
}

async function main() {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await guard()
  const [admin, resolver, gatekeeper, wallets] = await Promise.all([
    Promise.resolve(signer('PREDICTION_ADMIN_SECRET_BASE64')),
    Promise.resolve(signer('PREDICTION_RESOLVER_SECRET_BASE64')),
    Promise.resolve(signer('PREDICTION_GATEKEEPER_SECRET_BASE64')),
    demoWallets(),
  ])
  const existingConfig = await client.readConfig('finalized').catch((error: unknown) => {
    if (shouldInitializeMissingConfig(mode, error)) return null
    throw error
  })
  if (!existingConfig) {
    const envelope = await client.buildInitializeConfig({
      adminSigner: admin,
      resolver: resolver.publicKey.toBase58(),
      gatekeeper: gatekeeper.publicKey.toBase58(),
    })
    await submitPersisted('initialize-config', envelope, [admin])
  }
  const [config, decimals] = await Promise.all([
    client.readConfig('finalized'),
    client.readSkrMintDecimals('finalized'),
  ])
  if (
    config.admin !== admin.publicKey.toBase58() ||
    config.resolver !== resolver.publicKey.toBase58() ||
    config.gatekeeper !== gatekeeper.publicKey.toBase58()
  )
    throw new Error('Onchain config authorities do not match the supplied operator keys.')
  let manifest = await load<Manifest>('manifest.json')
  if (!manifest) {
    if (mode !== 'run')
      throw new Error('No prediction bootstrap manifest. Run mode is required once after deployment.')
    manifest = await createManifest(admin, resolver, gatekeeper, config.marketCounter, decimals)
  }
  if (
    manifest.programId !== programId.toBase58() ||
    manifest.skrMint !== mint.toBase58() ||
    manifest.quoteDecimals !== decimals ||
    manifest.admin !== config.admin ||
    manifest.resolver !== config.resolver ||
    manifest.gatekeeper !== config.gatekeeper
  )
    throw new Error('Persisted bootstrap manifest does not match the live config.')
  manifest = await extendManifest(manifest, config.marketCounter)

  if (mode === 'run') {
    for (const planned of manifest.markets) {
      const existing = await client.readMarket(planned.address, 'finalized').catch((error: unknown) => {
        if (error instanceof PredictionCodecError && error.code === 'ACCOUNT_NOT_FOUND') return null
        throw error
      })
      if (existing) assertMarket(existing, planned)
      else {
        const envelope = await client.buildCreateMarket({
          admin: admin.publicKey.toBase58(),
          adminSigner: admin,
          marketId: planned.marketId,
          args: planned.args,
        })
        await submitPersisted(`create-${planned.postId}`, envelope, [admin])
        assertMarket(await client.readMarket(planned.address, 'finalized'), planned)
      }
    }
    for (const [marketIndex, planned] of manifest.markets.entries()) {
      for (const { walletIndex, side, amount: plannedAmount } of liquidityPlan(marketIndex)) {
        const wallet = wallets[walletIndex]
        if (!wallet) throw new Error(`${planned.postId}: demo wallet ${walletIndex + 1} is missing.`)
        const demoIdentity = `demo-liquidity:${wallet.publicKey.toBase58()}`
        const identity = predictionIdentityHash(demoIdentity)
        const existing = await client.readPosition({
          market: planned.address,
          identityHash: identity,
          commitment: 'finalized',
        })
        if (existing) continue
        const ata = getAssociatedTokenAddressSync(mint, wallet.publicKey)
        const balance = await getAccount(connection, ata, 'finalized', TOKEN_PROGRAM_ID)
        const amount = BigInt(plannedAmount) * 10n ** BigInt(decimals)
        if (balance.amount < amount)
          throw new Error(`${wallet.publicKey.toBase58()} lacks Test SKR for demo escrow.`)
        const envelope = await client.buildPlacePrediction({
          predictor: wallet.publicKey.toBase58(),
          gatekeeperSigner: gatekeeper,
          market: planned.address,
          identityHash: identity,
          side,
          amount: amount.toString(),
          predictorToken: ata.toBase58(),
        })
        await submitPersisted(`stake-${planned.postId}-${walletIndex + 1}`, envelope, [wallet, gatekeeper])
      }
    }
  }
  const projection = await verifyAndProject(manifest, wallets)
  console.log(
    JSON.stringify({
      verified: true,
      mode,
      programId: manifest.programId,
      config: config.address,
      marketCount: projection.markets.length,
      positionCount: projection.positions.length,
      projection: resolve(directory, 'db-projection.json'),
    }),
  )
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown prediction bootstrap failure.'
  console.error(message.replace(rpcUrl, '[rpc]'))
  process.exitCode = 1
})
