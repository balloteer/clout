import AsyncStorage from '@react-native-async-storage/async-storage'
import { postJson } from './api'
import type { WalletState } from './wallet-context'
export type BuiltIntent = { intentId: string; transactionBase64: string; simulation: { slot: number } }
export type PendingTransaction = {
  intentId: string
  signature: string
  owner: string
  postId?: string
  description?: string
  signedTransactionBase64?: string
  minContextSlot?: number
  registrationConfirmed?: boolean
  broadcasted?: boolean
}
export type TransactionResult = { status: 'confirmed' | 'pending' | 'failed' | 'expired'; signature: string }
const key = (owner: string) => `clout:pending-trade:${owner}`
const activeOwners = new Set<string>()
export async function getPending(owner: string): Promise<PendingTransaction | null> {
  const raw = await AsyncStorage.getItem(key(owner))
  if (!raw) return null
  const record = JSON.parse(raw) as PendingTransaction
  if (record.owner !== owner || !record.signature || !record.intentId)
    throw new Error('Saved transaction data could not be read. Check wallet activity before proceeding.')
  return record
}
export async function confirmPending(owner: string, wallet?: WalletState): Promise<TransactionResult> {
  return withOwnerLock(owner, () => confirmPendingUnlocked(owner, wallet))
}
async function withOwnerLock<T>(owner: string, run: () => Promise<T>): Promise<T> {
  if (activeOwners.has(owner)) throw new Error('A wallet request is already in progress.')
  activeOwners.add(owner)
  try {
    return await run()
  } finally {
    activeOwners.delete(owner)
  }
}
async function savePending(pending: PendingTransaction) {
  await AsyncStorage.setItem(key(pending.owner), JSON.stringify(pending))
}
async function registerPending(pending: PendingTransaction) {
  await postJson(`/v1/intents/${pending.intentId}/signature`, { signature: pending.signature })
  const registered = { ...pending, registrationConfirmed: true }
  await savePending(registered)
  return registered
}
async function reconcilePending(owner: string, pending: PendingTransaction) {
  const result = await postJson<TransactionResult>(`/v1/transactions/${pending.intentId}/confirm`, {
    signature: pending.signature,
  })
  if (['confirmed', 'failed', 'expired'].includes(result.status)) await AsyncStorage.removeItem(key(owner))
  return { ...result, signature: pending.signature }
}
async function confirmPendingUnlocked(owner: string, wallet?: WalletState): Promise<TransactionResult> {
  let pending = await getPending(owner)
  if (!pending) throw new Error('There is no transaction waiting for confirmation.')
  if (!pending.registrationConfirmed) pending = await registerPending(pending)
  if (!pending.broadcasted && pending.signedTransactionBase64) {
    if (!wallet?.address || wallet.address !== owner)
      throw new Error('Connect the wallet that signed this transaction before retrying it.')
    let signature: string
    try {
      signature = await wallet.broadcastSigned(pending.signedTransactionBase64, pending.minContextSlot ?? 0)
    } catch {
      // A response may be lost after the transaction lands, or its blockhash
      // may expire while the app is closed. Ask the authoritative intent state
      // before deciding whether this recovery record can be removed.
      return await reconcilePending(owner, pending)
    }
    if (signature !== pending.signature)
      throw new Error('The saved transaction signature does not match its recovery record.')
    pending = { ...pending, broadcasted: true }
    await savePending(pending)
  }
  return await reconcilePending(owner, pending)
}
export async function executeIntent(
  built: BuiltIntent,
  wallet: WalletState,
  description = 'Wallet transaction',
): Promise<TransactionResult> {
  if (!wallet.address) throw new Error('Connect your wallet first.')
  const owner = wallet.address
  return withOwnerLock(owner, async () => {
    if (await getPending(owner))
      throw new Error('A previous transaction still needs confirmation. Check it before submitting another.')
    const signature = await wallet.send(
      built.transactionBase64,
      built.simulation.slot,
      async (signature, signedTransactionBase64) => {
        const record = {
          intentId: built.intentId,
          signature,
          owner,
          description,
          signedTransactionBase64,
          minContextSlot: built.simulation.slot,
          registrationConfirmed: false,
          broadcasted: false,
        } satisfies PendingTransaction
        await savePending(record)
        try {
          await registerPending(record)
        } catch {
          // The server may have committed the idempotent registration before its
          // response was lost. Retry the exact signature while the signed wallet
          // transaction is still available for broadcast, and always retain the
          // recovery record if connectivity remains ambiguous.
          await registerPending(record)
        }
      },
    )
    const pending = await getPending(owner)
    if (!pending || pending.intentId !== built.intentId || pending.signature !== signature)
      throw new Error('Signed transaction recovery could not be verified after broadcast.')
    await savePending({ ...pending, broadcasted: true })
    return await confirmPendingUnlocked(owner, wallet)
  })
}
