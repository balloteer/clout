import type { Connection } from '@solana/web3.js'
import type { BuiltLaunch, BuiltTrade, MarketService, TransactionEnvelope } from '@clout/markets'
import { ApiError, type Repository, type TransactionIntent } from './domain.js'
import { isDemoTrade } from './demo-activity.js'
import type { PredictionService } from './prediction-service.js'

export async function reconcileIntent(
  repository: Repository,
  markets: MarketService | undefined,
  intent: TransactionIntent,
  signature: string,
  chain?: Connection,
  predictions?: PredictionService,
) {
  const result =
    intent.kind === 'prediction-stake' || intent.kind === 'prediction-claim'
      ? predictions
        ? await predictions.reconcile(intent, signature)
        : (() => {
            throw new ApiError(503, 'PREDICTIONS_UNAVAILABLE', 'Predictions are not configured yet.')
          })()
      : !markets
        ? (() => {
            throw new ApiError(503, 'MARKETS_UNAVAILABLE', 'Test SKR markets are not configured yet.')
          })()
        : intent.kind === 'trade'
          ? await markets.reconcileTrade({ signature, trade: intent.envelope as unknown as BuiltTrade })
          : await markets.reconcile({
              signature,
              transaction: intent.envelope as unknown as TransactionEnvelope,
            })
  if (!(await repository.updateIntent(intent.id, result.status, signature))) {
    const stored = await repository.getIntent(intent.id)
    if (!stored || stored.signature !== signature || stored.state !== 'finalized')
      throw new ApiError(409, 'SIGNATURE_MISMATCH', 'This request already tracks another signature.')
  }
  if (result.status === 'failed' || result.status === 'expired')
    await repository.reconcile(signature, 'dropped')
  if (result.status !== 'confirmed') return result
  if (intent.kind === 'launch')
    await repository.attachMarket(intent.postId, (intent.envelope as unknown as BuiltLaunch).market)
  if (intent.kind === 'trade') {
    if (!('tokenDeltas' in result)) throw new Error('Trade reconciliation returned an invalid result.')
    const built = intent.envelope as unknown as BuiltTrade
    const base = BigInt(result.tokenDeltas[built.quote.market.baseMint] ?? '0')
    const quote = BigInt(result.tokenDeltas[built.quote.market.quoteMint] ?? '0')
    if (base !== 0n && quote !== 0n) {
      const snapshot = intent.envelope as unknown as BuiltTrade & {
        sgtMint?: string | null
        identityVerification?: 'verified' | 'ineligible' | 'unavailable'
      }
      await repository.ingest(
        [
          {
            signature,
            instructionPath: 'verified-intent',
            slot: result.slot,
            wallet: intent.wallet,
            postId: intent.postId,
            kind: base > 0n ? 'buy' : 'sell',
            baseAmount: (base < 0n ? -base : base).toString(),
            quoteAmount: (quote < 0n ? -quote : quote).toString(),
            finality: 'confirmed',
            observedAt:
              typeof result.blockTime === 'number' && Number.isFinite(result.blockTime)
                ? new Date(result.blockTime * 1000).toISOString()
                : null,
            sgtMint: snapshot.identityVerification === 'verified' ? (snapshot.sgtMint ?? null) : null,
            identityVerification: snapshot.identityVerification ?? 'ineligible',
            ...(isDemoTrade(intent) ? { demoActivity: true } : {}),
          },
        ],
        { source: 'wallet-intents', signature, slot: result.slot },
      )
    }
  }
  if (chain) {
    const status = (await chain.getSignatureStatuses([signature], { searchTransactionHistory: true }))
      .value[0]
    if (status && !status.err && status.confirmationStatus === 'finalized') {
      await repository.reconcile(signature, 'finalized')
      await repository.updateIntent(intent.id, 'finalized', signature)
    }
  }
  return result
}

/** Restart-safe polling of persisted signatures; never builds, signs or sends another transaction. */
export async function reconcilePending(
  repository: Repository,
  markets: MarketService | undefined,
  chain: Connection,
  predictions?: PredictionService,
) {
  const height = await chain.getBlockHeight('confirmed')
  const results = await Promise.allSettled(
    (await repository.listUnsettledIntents()).map(async (intent) => {
      if (intent.signature)
        return reconcileIntent(repository, markets, intent, intent.signature, chain, predictions)
      if (height > Number(intent.envelope.lastValidBlockHeight))
        await repository.updateIntent(intent.id, 'expired', null)
      return undefined
    }),
  )
  return { checked: results.length, failed: results.filter((result) => result.status === 'rejected').length }
}
