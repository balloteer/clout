import { createMarketService, createMockSkrFaucetAdapter, type TradeQuote } from '@clout/markets'
import { Keypair, Connection } from '@solana/web3.js'
import { PredictionClient } from '@clout/predictions'
import { createApp } from './app.js'
import { MemoryRepository } from './memory.js'
import { PostgresRepository } from './postgres.js'
import { reconcilePendingUploads, type MediaService } from './media.js'
import { SupabaseMedia } from './supabase-media.js'
import { LocalMedia } from './local-media.js'
import { fileURLToPath } from 'node:url'
import { reconcilePending } from './transactions.js'
import { LinkedAccountService } from './linked-accounts.js'
import { PostgresLinkedStore } from './linked-store.js'
import { TokenVault, XProvider } from './linked-provider.js'
import { FaucetService } from './faucet.js'
import { parseTrustProxyHops } from './request-ip.js'
import { parseAndroidAppIdentity } from './app-identity.js'
import { resolveAllowedOrigins, resolveOrigin, resolveTrustProxyHops } from './runtime-config.js'
import { SkrIdentityResolver } from './identity.js'
import { MainnetSeekerVerifier } from './seeker.js'
import { PredictionService } from './prediction-service.js'
import { SolanaPredictionAdapter } from './prediction-adapter.js'

const env = process.env
const connected = env.CLOUT_MODE === 'connected'
const vercel = env.VERCEL === '1'
const render = env.RENDER === 'true'
const externallyScheduledRecovery = vercel || render
if (env.NODE_ENV === 'production' && !connected) throw new Error('Production requires CLOUT_MODE=connected.')
if (connected && !env.DATABASE_URL) throw new Error('Connected mode requires DATABASE_URL.')
const repository = connected ? new PostgresRepository(env.DATABASE_URL!) : new MemoryRepository()
const origin = resolveOrigin(env)
const allowedOrigins = resolveAllowedOrigins(env, origin)
if (env.MAINTENANCE_SECRET && env.MAINTENANCE_SECRET.length < 32)
  throw new Error('MAINTENANCE_SECRET must contain at least 32 characters.')
if (externallyScheduledRecovery && connected && !env.MAINTENANCE_SECRET)
  throw new Error('Connected autoscaling deployments require MAINTENANCE_SECRET for durable recovery.')
const tradingConfigured = connected && !!env.SOLANA_DEVNET_RPC_URL && !!env.SKR_DEVNET_MINT
const markets = tradingConfigured
  ? createMarketService(
      {
        cluster: 'devnet',
        rpcUrl: env.SOLANA_DEVNET_RPC_URL!,
        quoteMint: env.SKR_DEVNET_MINT!,
        quoteDecimals: Number(env.SKR_DECIMALS ?? 6),
        dbcConfigAddress: env.METEORA_DBC_CONFIG,
      },
      {
        store: {
          get: async (id) => ((await repository.getQuote(id)) ?? undefined) as TradeQuote | undefined,
          set: async (quote) => repository.putQuote(quote.id, quote as unknown as Record<string, unknown>),
        },
      },
    )
  : undefined
let media: MediaService | undefined
if (connected && env.SUPABASE_URL && (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY))
  media = new SupabaseMedia({
    url: env.SUPABASE_URL,
    secretKey: (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)!,
    stagingBucket: env.SUPABASE_UPLOAD_BUCKET,
    publicBucket: env.SUPABASE_VIDEO_BUCKET,
  })
else if (env.LOCAL_UPLOADS_ENABLED === 'true') {
  const host = new URL(origin).hostname
  if (env.NODE_ENV === 'production' || !['127.0.0.1', 'localhost', '[::1]'].includes(host))
    throw new Error('Local uploads require a non-production loopback CLOUT_ORIGIN.')
  media = new LocalMedia(
    origin,
    fileURLToPath(new URL('../../../.tooling/uploads/', import.meta.url)),
    (uid, videoUrl) => repository.updateStream(uid, 'ready', videoUrl, null),
    (uid) => repository.updateStream(uid, 'failed', null, null),
  )
}
let linkedAccounts: LinkedAccountService | undefined
if (env.LINKED_ACCOUNTS_ENABLED === 'true') {
  if (
    !(repository instanceof PostgresRepository) ||
    !media ||
    !env.X_CLIENT_ID ||
    !env.X_CLIENT_SECRET ||
    !env.LINKED_ACCOUNTS_ENCRYPTION_KEY
  )
    throw new Error(
      'Linked accounts require persistent storage, X OAuth credentials, token encryption and durable video storage.',
    )
  linkedAccounts = new LinkedAccountService(
    new PostgresLinkedStore(repository.sql),
    repository,
    new XProvider(env.X_CLIENT_ID, env.X_CLIENT_SECRET, `${origin}/v1/linked-accounts/x/callback`),
    new TokenVault(env.LINKED_ACCOUNTS_ENCRYPTION_KEY),
    media,
    origin,
  )
}
let importing = false
const importTimer =
  !externallyScheduledRecovery && linkedAccounts
    ? setInterval(() => {
        if (importing) return
        importing = true
        void linkedAccounts!
          .run()
          .then((result) => {
            if (result.failed) console.error('Some linked imports need recovery review.')
          })
          .catch(() => console.error('Linked imports temporarily unavailable.'))
          .finally(() => {
            importing = false
          })
      }, 60_000)
    : undefined
importTimer?.unref()
const chain = tradingConfigured
  ? new Connection(env.SOLANA_DEVNET_RPC_URL!, {
      commitment: 'confirmed',
      disableRetryOnRateLimit: true,
      fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15000) }),
    })
  : undefined
const mainnetIdentityRpc = env.SOLANA_MAINNET_SEEKER_RPC_URL ?? env.SOLANA_MAINNET_IDENTITY_RPC_URL
const identity = env.SOLANA_MAINNET_IDENTITY_RPC_URL
  ? new SkrIdentityResolver(
      new Connection(env.SOLANA_MAINNET_IDENTITY_RPC_URL, {
        commitment: 'confirmed',
        disableRetryOnRateLimit: true,
        fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15000) }),
      }),
    )
  : undefined
const seeker = mainnetIdentityRpc ? new MainnetSeekerVerifier(mainnetIdentityRpc) : undefined
// Transactions remain devnet-only. The optional mainnet client performs read-only .skr lookups.
const predictionSecret = (name: string) => {
  const encoded = env[name]
  if (!encoded) throw new Error(`${name} is required when predictions are enabled.`)
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length !== 64 || bytes.toString('base64') !== encoded)
    throw new Error(`${name} must be a canonical base64 Solana keypair.`)
  try {
    return Keypair.fromSecretKey(bytes)
  } finally {
    bytes.fill(0)
  }
}
let predictions: PredictionService | undefined
if (env.PREDICTIONS_ENABLED === 'true') {
  if (!connected || !tradingConfigured || !seeker || !env.PREDICTION_PROGRAM_ID)
    throw new Error(
      'Predictions require connected storage, devnet Test SKR, mainnet Seeker verification and PREDICTION_PROGRAM_ID.',
    )
  const gatekeeper = predictionSecret('PREDICTION_GATEKEEPER_SECRET_BASE64')
  const resolver = predictionSecret('PREDICTION_RESOLVER_SECRET_BASE64')
  const predictionClient = new PredictionClient({
    cluster: 'devnet',
    rpcUrl: env.SOLANA_DEVNET_RPC_URL!,
    skrMint: env.SKR_DEVNET_MINT!,
    programId: env.PREDICTION_PROGRAM_ID,
    priorityFeeMicroLamports: Number(env.PREDICTION_PRIORITY_FEE_MICROLAMPORTS ?? 1_000),
  })
  const config = await predictionClient.readConfig('finalized')
  const quoteDecimals = await predictionClient.readSkrMintDecimals('finalized')
  const configuredQuoteDecimals = Number(env.SKR_DECIMALS ?? 6)
  if (quoteDecimals !== configuredQuoteDecimals)
    throw new Error('SKR_DECIMALS does not match the configured devnet Test SKR mint.')
  if (config.gatekeeper !== gatekeeper.publicKey.toBase58())
    throw new Error('Prediction gatekeeper secret does not match the deployed config.')
  if (config.resolver !== resolver.publicKey.toBase58())
    throw new Error('Prediction resolver secret does not match the deployed config.')
  predictions = new PredictionService(
    repository,
    new SolanaPredictionAdapter(predictionClient, repository, gatekeeper, resolver, quoteDecimals),
    seeker,
  )
}
let predictionResolutionPromise: Promise<{ checked: number; resolved: number; failed: number }> | undefined
const resolvePredictions = () => {
  if (predictionResolutionPromise || !predictions)
    return predictionResolutionPromise ?? Promise.resolve({ checked: 0, resolved: 0, failed: 0 })
  predictionResolutionPromise = predictions
    .resolveDue()
    .then((result) => {
      if (result.failed) console.error('Some due prediction markets remain unresolved.')
      return result
    })
    .finally(() => {
      predictionResolutionPromise = undefined
    })
  return predictionResolutionPromise
}
if (env.REWARDS_ENABLED === 'true')
  throw new Error('SGT rewards are unavailable in the devnet-only alpha. Use the bounded mock SKR faucet.')
let faucet: FaucetService | undefined
if (env.FAUCET_ENABLED === 'true') {
  if (
    !connected ||
    !tradingConfigured ||
    !env.FAUCET_CAMPAIGN_ID ||
    !env.FAUCET_AMOUNT_UNITS ||
    !(env.FAUCET_MAX_DAILY_CLAIMS ?? env.FAUCET_MAX_CLAIMS) ||
    !env.FAUCET_MAX_SUPPLY_UNITS ||
    !env.FAUCET_MINT_AUTHORITY_SECRET_BASE64
  )
    throw new Error(
      'The enabled faucet requires persistent storage, a bounded campaign, devnet mock mint and funded mint authority.',
    )
  const encoded = env.FAUCET_MINT_AUTHORITY_SECRET_BASE64
  const key = Buffer.from(encoded, 'base64')
  if (key.length !== 64 || key.toString('base64') !== encoded)
    throw new Error('Invalid faucet mint authority key encoding.')
  const transport = createMockSkrFaucetAdapter({
    marketConfig: {
      cluster: 'devnet',
      rpcUrl: env.SOLANA_DEVNET_RPC_URL!,
      quoteMint: env.SKR_DEVNET_MINT!,
      quoteDecimals: Number(env.SKR_DECIMALS ?? 6),
    },
    secretKeyUint8Array: key,
    maxAmountIn: env.FAUCET_AMOUNT_UNITS,
    maxSupplyIn: env.FAUCET_MAX_SUPPLY_UNITS,
  })
  key.fill(0)
  faucet = new FaucetService(
    repository,
    {
      id: env.FAUCET_CAMPAIGN_ID,
      symbol: 'SKR',
      mint: env.SKR_DEVNET_MINT!,
      amount: env.FAUCET_AMOUNT_UNITS,
      maxClaims: Number(env.FAUCET_MAX_DAILY_CLAIMS ?? env.FAUCET_MAX_CLAIMS),
      period: 'utc-day',
      enabled: true,
      authority: transport.treasury,
      maxSupply: env.FAUCET_MAX_SUPPLY_UNITS,
    },
    Number(env.SKR_DECIMALS ?? 6),
    transport,
  )
  await faucet.initialize()
}
let minting = false
const faucetTimer =
  !externallyScheduledRecovery && faucet
    ? setInterval(() => {
        if (minting) return
        minting = true
        void faucet!
          .resume()
          .then((result) => {
            if (result.failed) console.error('Some faucet claims remain unrecovered.')
          })
          .catch(() => console.error('Faucet recovery temporarily unavailable.'))
          .finally(() => {
            minting = false
          })
      }, 15000)
    : undefined
faucetTimer?.unref()
let reconciliationPromise:
  Promise<{ transactions: 'ok' | 'failed'; predictions?: 'ok' | 'failed' }> | undefined
const recoverTransactionsAndPredictions = () => {
  if (reconciliationPromise) return reconciliationPromise
  reconciliationPromise = (async () => {
    if (!markets || !chain) return { transactions: 'failed' as const }
    const transactionResult = await reconcilePending(repository, markets, chain, predictions)
    if (transactionResult.failed)
      return {
        transactions: 'failed' as const,
        ...(predictions ? { predictions: 'failed' as const } : {}),
      }
    if (!predictions) return { transactions: 'ok' as const }
    const predictionResult = await resolvePredictions()
    return {
      transactions: 'ok' as const,
      predictions: predictionResult.failed ? ('failed' as const) : ('ok' as const),
    }
  })().finally(() => {
    reconciliationPromise = undefined
  })
  return reconciliationPromise
}
const reconciliationTimer =
  !externallyScheduledRecovery && markets && chain
    ? setInterval(() => {
        void recoverTransactionsAndPredictions()
          .then((result) => {
            if (result.transactions === 'failed')
              console.error('Some transaction intents remain unreconciled.')
            else if (result.predictions === 'failed')
              console.error('Some due prediction markets remain unresolved.')
          })
          .catch(() => console.error('Transaction reconciliation temporarily unavailable.'))
      }, 15000)
    : undefined
reconciliationTimer?.unref()
if (!externallyScheduledRecovery && markets && chain)
  void recoverTransactionsAndPredictions().catch(() =>
    console.error('Initial transaction reconciliation temporarily unavailable.'),
  )
let uploadRecoveryPromise: Promise<void> | undefined
let uploadRecoveryCursor: { createdAt: string; id: string } | undefined
const recoverUploads = () => {
  if (uploadRecoveryPromise || !media?.inspectVideo) return uploadRecoveryPromise ?? Promise.resolve()
  uploadRecoveryPromise = (async () => {
    try {
      const result = await reconcilePendingUploads(repository, media, 25, uploadRecoveryCursor)
      uploadRecoveryCursor = result.next
      if (result.failed) console.error('Some video uploads could not be inspected during recovery.')
    } catch {
      console.error('Video upload recovery temporarily unavailable.')
    } finally {
      uploadRecoveryPromise = undefined
    }
  })()
  return uploadRecoveryPromise
}
if (!externallyScheduledRecovery) void recoverUploads()
const uploadRecoveryTimer =
  !externallyScheduledRecovery && media?.inspectVideo
    ? setInterval(() => void recoverUploads(), 60_000)
    : undefined
uploadRecoveryTimer?.unref()
let maintenancePromise: Promise<{ ok: boolean; jobs: Record<string, string> }> | undefined
const runMaintenance = () => {
  if (maintenancePromise) return maintenancePromise
  maintenancePromise = (async () => {
    const jobs: Array<[string, () => Promise<unknown>]> = []
    if (linkedAccounts)
      jobs.push([
        'linkedAccounts',
        async () => {
          const result = await linkedAccounts.run(5)
          if (result.failed) throw new Error('Linked-account recovery was incomplete.')
        },
      ])
    if (faucet)
      jobs.push([
        'faucet',
        async () => {
          const result = await faucet.resume(2)
          if (result.failed) throw new Error('Faucet recovery was incomplete.')
        },
      ])
    if (media?.inspectVideo)
      jobs.push([
        'uploads',
        async () => {
          // A Storage reconciliation may stream and validate a 50 MiB video. Keep each
          // one-minute platform invocation bounded to one concurrent batch.
          const result = await reconcilePendingUploads(repository, media, 3, undefined, true)
          if (result.failed) throw new Error('Upload recovery was incomplete.')
        },
      ])
    const results = await Promise.allSettled(jobs.map(([, run]) => run()))
    const statuses: Record<string, string> = Object.fromEntries(
      jobs.map(([name], index) => [name, results[index].status === 'fulfilled' ? 'ok' : 'failed']),
    )
    if (markets && chain) {
      try {
        Object.assign(statuses, await recoverTransactionsAndPredictions())
      } catch {
        statuses.transactions = 'failed'
        if (predictions) statuses.predictions = 'failed'
      }
    } else if (predictions) {
      statuses.transactions = 'failed'
      statuses.predictions = 'failed'
    }
    const ok =
      results.every((result) => result.status === 'fulfilled') &&
      Object.values(statuses).every((status) => status === 'ok')
    if (!ok)
      console.error('Maintenance recovery partially failed', {
        jobs: Object.entries(statuses)
          .filter(([, status]) => status === 'failed')
          .map(([name]) => name),
      })
    return { ok, jobs: statuses }
  })().finally(() => {
    maintenancePromise = undefined
  })
  return maintenancePromise
}
const { server } = createApp({
  repository,
  origin,
  mode: connected ? 'connected' : 'demo',
  allowedOrigins,
  trustProxyHops: parseTrustProxyHops(resolveTrustProxyHops(env)),
  androidAppIdentity: parseAndroidAppIdentity(
    env.ANDROID_APP_SHA256_CERT_FINGERPRINT,
    env.ANDROID_APP_PACKAGE,
  ),
  markets,
  media,
  linkedAccounts,
  faucet,
  webhookSecret: env.CLOUDFLARE_STREAM_WEBHOOK_SECRET,
  quoteMint: tradingConfigured ? env.SKR_DEVNET_MINT : undefined,
  quoteDecimals: Number(env.SKR_DECIMALS ?? 6),
  chain,
  identity,
  seeker,
  predictions,
  maintenance: connected ? runMaintenance : undefined,
  maintenanceSecret: env.MAINTENANCE_SECRET,
})
const port = Number(env.PORT ?? 8787)
const host = env.HOST ?? '127.0.0.1'
server.listen(port, host, () =>
  console.log(
    `Clout API listening on http://${host}:${port} (${connected ? 'connected devnet' : 'sample feed; markets disabled'})`,
  ),
)
let shuttingDown = false
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    if (shuttingDown) return
    shuttingDown = true
    clearInterval(reconciliationTimer)
    clearInterval(uploadRecoveryTimer)
    clearInterval(importTimer)
    clearInterval(faucetTimer)
    server.close(() => {
      void (async () => {
        await uploadRecoveryPromise
        await maintenancePromise
        await reconciliationPromise
        await predictionResolutionPromise
        await repository.close()
        process.exit(0)
      })()
    })
  })
