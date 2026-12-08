import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import type { WalletState } from './wallet-context'

// Exercise the actual native helper with deterministic storage and HTTP, without loading native modules.
function harness(saved = new Map<string, string>()) {
  const file = ['src/lib/transactions.ts', 'apps/mobile/src/lib/transactions.ts']
    .map((file) => resolve(file))
    .find(existsSync)
  assert.ok(file)
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText
  const requests: {
    path: string
    finish: (result: { status: string }) => void
    fail: (error: Error) => void
  }[] = []
  const exported = {}
  runInNewContext(source, {
    exports: exported,
    module: { exports: exported },
    Set,
    JSON,
    Error,
    require: (name: string) =>
      name.includes('async-storage')
        ? {
            getItem: async (key: string) => saved.get(key) ?? null,
            setItem: async (key: string, value: string) => {
              saved.set(key, value)
            },
            removeItem: async (key: string) => {
              saved.delete(key)
            },
          }
        : {
            postJson: (path: string) =>
              new Promise((finish, fail) => {
                requests.push({ path, finish, fail })
              }),
          },
  })
  const transactions = exported as typeof import('./transactions')
  const seed = (owner: string, intentId: string) =>
    saved.set(
      `clout:pending-trade:${owner}`,
      JSON.stringify({
        owner,
        intentId,
        signature: `sig-${intentId}`,
        registrationConfirmed: true,
        broadcasted: true,
      }),
    )
  return { ...transactions, saved, requests, seed }
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

test('late recovery cannot clear a newer signed transaction across different screens', async () => {
  const tx = harness()
  tx.seed('wallet', 'A')
  const first = tx.confirmPending('wallet')
  await tick()
  await assert.rejects(tx.confirmPending('wallet'), /already in progress/)
  assert.equal(tx.requests.length, 1, 'second screen cannot send a concurrent confirmation')
  tx.requests[0].finish({ status: 'confirmed' })
  await first

  let releaseBroadcast!: () => void
  const broadcast = new Promise<void>((resolve) => {
    releaseBroadcast = resolve
  })
  const wallet: WalletState = {
    address: 'wallet',
    busy: false,
    native: true,
    connectAvailable: true,
    seeker: false,
    connect: async () => {},
    disconnect: async () => {},
    send: async (_bytes, _slot, persist) => {
      await persist('sig-B', 'signed-B')
      await broadcast
      return 'sig-B'
    },
    broadcastSigned: async () => 'sig-B',
  }
  const second = tx.executeIntent(
    { intentId: 'B', transactionBase64: 'unsigned', simulation: { slot: 10 } },
    wallet,
  )
  await tick()
  assert.equal((await tx.getPending('wallet'))?.intentId, 'B')
  assert.equal(tx.requests[1].path, '/v1/intents/B/signature', 'signature is registered before broadcast')
  await assert.rejects(tx.confirmPending('wallet'), /already in progress/)
  assert.equal((await tx.getPending('wallet'))?.intentId, 'B', 'signed recovery survives late UI actions')
  tx.requests[1].finish({ status: 'registered' })
  await tick()
  releaseBroadcast()
  await tick()
  assert.equal(tx.requests[2].path, '/v1/transactions/B/confirm')
  tx.requests[2].finish({ status: 'pending' })
  await second
  assert.equal((await tx.getPending('wallet'))?.intentId, 'B')
  const confirmed = tx.confirmPending('wallet', wallet)
  await tick()
  tx.requests[3].finish({ status: 'confirmed' })
  await confirmed
  assert.equal(await tx.getPending('wallet'), null)
})

test('RPC failure preserves recovery and releases only that wallet lock', async () => {
  const tx = harness()
  tx.seed('one', 'A')
  tx.seed('two', 'B')
  const first = tx.confirmPending('one')
  const other = tx.confirmPending('two')
  await tick()
  assert.equal(tx.requests.length, 2, 'unrelated wallets can independently recover')
  tx.requests[0].fail(new Error('RPC offline'))
  await assert.rejects(first, /RPC offline/)
  tx.requests[1].finish({ status: 'confirmed' })
  await other
  assert.equal((await tx.getPending('one'))?.intentId, 'A')
  const retry = tx.confirmPending('one')
  await tick()
  tx.requests[2].finish({ status: 'confirmed' })
  await retry
  assert.equal(await tx.getPending('one'), null)
})

test('ambiguous registration retries idempotently and then broadcasts the same signed transaction', async () => {
  const tx = harness()
  let broadcasted = false
  const wallet: WalletState = {
    address: 'wallet',
    busy: false,
    native: true,
    connectAvailable: true,
    seeker: true,
    connect: async () => {},
    disconnect: async () => {},
    send: async (_bytes, _slot, beforeBroadcast) => {
      await beforeBroadcast('sig-call', 'signed-call')
      broadcasted = true
      return 'sig-call'
    },
    broadcastSigned: async () => 'sig-call',
  }
  const executing = tx.executeIntent(
    { intentId: 'call', transactionBase64: 'signed-later', simulation: { slot: 11 } },
    wallet,
  )
  await tick()
  assert.equal(tx.requests[0].path, '/v1/intents/call/signature')
  assert.equal(broadcasted, false)
  assert.equal((await tx.getPending('wallet'))?.signature, 'sig-call')
  tx.requests[0].fail(new Error('registration response lost'))
  await tick()
  assert.equal(tx.requests[1].path, '/v1/intents/call/signature')
  assert.equal((await tx.getPending('wallet'))?.signature, 'sig-call')
  tx.requests[1].finish({ status: 'registered' })
  await tick()
  assert.equal(broadcasted, true)
  assert.equal(tx.requests[2].path, '/v1/transactions/call/confirm')
  tx.requests[2].finish({ status: 'pending' })
  await executing
  assert.equal((await tx.getPending('wallet'))?.signature, 'sig-call')
})

test('repeated registration failure preserves the signed recovery record', async () => {
  const tx = harness()
  const wallet: WalletState = {
    address: 'wallet',
    busy: false,
    native: true,
    connectAvailable: true,
    seeker: true,
    connect: async () => {},
    disconnect: async () => {},
    send: async (_bytes, _slot, beforeBroadcast) => {
      await beforeBroadcast('sig-old', 'signed-old')
      return 'sig-old'
    },
    broadcastSigned: async () => 'sig-old',
  }
  const executing = tx.executeIntent(
    { intentId: 'old', transactionBase64: 'signed-later', simulation: { slot: 11 } },
    wallet,
  )
  await tick()
  tx.requests[0].fail(new Error('registration offline'))
  await tick()
  assert.equal(tx.requests[1].path, '/v1/intents/old/signature')
  tx.requests[1].fail(new Error('registration still offline'))
  await assert.rejects(executing, /registration still offline/)
  assert.equal((await tx.getPending('wallet'))?.intentId, 'old')
  assert.equal((await tx.getPending('wallet'))?.signedTransactionBase64, 'signed-old')
})

test('restart re-registers and rebroadcasts the exact signed transaction before confirmation', async () => {
  const saved = new Map<string, string>()
  const beforeRestart = harness(saved)
  const signingWallet: WalletState = {
    address: 'wallet',
    busy: false,
    native: true,
    connectAvailable: true,
    seeker: true,
    connect: async () => {},
    disconnect: async () => {},
    send: async (_bytes, _slot, beforeBroadcast) => {
      await beforeBroadcast('sig-restart', 'exact-signed-transaction')
      return 'sig-restart'
    },
    broadcastSigned: async () => 'sig-restart',
  }
  const interrupted = beforeRestart.executeIntent(
    { intentId: 'restart', transactionBase64: 'unsigned', simulation: { slot: 42 } },
    signingWallet,
  )
  await tick()
  beforeRestart.requests[0].fail(new Error('registration response lost'))
  await tick()
  beforeRestart.requests[1].fail(new Error('registration still unreachable'))
  await assert.rejects(interrupted, /registration still unreachable/)

  const recoveredRecord = await beforeRestart.getPending('wallet')
  assert.equal(recoveredRecord?.registrationConfirmed, false)
  assert.equal(recoveredRecord?.broadcasted, false)
  assert.equal(recoveredRecord?.signedTransactionBase64, 'exact-signed-transaction')
  assert.equal(recoveredRecord?.minContextSlot, 42)

  const afterRestart = harness(saved)
  const events: string[] = []
  const recoveryWallet: WalletState = {
    ...signingWallet,
    broadcastSigned: async (transaction, slot) => {
      events.push(`broadcast:${transaction}:${slot}`)
      return 'sig-restart'
    },
  }
  const recovering = afterRestart.confirmPending('wallet', recoveryWallet)
  await tick()
  assert.equal(afterRestart.requests[0].path, '/v1/intents/restart/signature')
  assert.deepEqual(events, [], 'a signed transaction never broadcasts before registration succeeds')
  afterRestart.requests[0].finish({ status: 'registered' })
  await tick()
  assert.deepEqual(events, ['broadcast:exact-signed-transaction:42'])
  assert.equal(afterRestart.requests[1].path, '/v1/transactions/restart/confirm')
  afterRestart.requests[1].finish({ status: 'confirmed' })
  assert.equal((await recovering).status, 'confirmed')
  assert.equal(await afterRestart.getPending('wallet'), null)
})

test('restart never rebroadcasts while idempotent signature registration is unavailable', async () => {
  const saved = new Map<string, string>()
  saved.set(
    'clout:pending-trade:wallet',
    JSON.stringify({
      owner: 'wallet',
      intentId: 'blocked',
      signature: 'sig-blocked',
      signedTransactionBase64: 'signed-blocked',
      minContextSlot: 7,
      registrationConfirmed: false,
      broadcasted: false,
    }),
  )
  const tx = harness(saved)
  let broadcasts = 0
  const wallet: WalletState = {
    address: 'wallet',
    busy: false,
    native: true,
    connectAvailable: true,
    seeker: true,
    connect: async () => {},
    disconnect: async () => {},
    send: async () => 'unused',
    broadcastSigned: async () => {
      broadcasts++
      return 'sig-blocked'
    },
  }
  const recovering = tx.confirmPending('wallet', wallet)
  await tick()
  tx.requests[0].fail(new Error('registration unavailable'))
  await assert.rejects(recovering, /registration unavailable/)
  assert.equal(broadcasts, 0)
  assert.equal((await tx.getPending('wallet'))?.intentId, 'blocked')
})

test('expired rebroadcast reconciles the intent and only clears terminal recovery state', async () => {
  for (const status of ['pending', 'expired'] as const) {
    const saved = new Map<string, string>()
    saved.set(
      'clout:pending-trade:wallet',
      JSON.stringify({
        owner: 'wallet',
        intentId: `stale-${status}`,
        signature: `sig-${status}`,
        signedTransactionBase64: `signed-${status}`,
        minContextSlot: 7,
        registrationConfirmed: true,
        broadcasted: false,
      }),
    )
    const tx = harness(saved)
    const wallet: WalletState = {
      address: 'wallet',
      busy: false,
      native: true,
      connectAvailable: true,
      seeker: true,
      connect: async () => {},
      disconnect: async () => {},
      send: async () => 'unused',
      broadcastSigned: async () => {
        throw new Error('blockhash expired')
      },
    }
    const recovering = tx.confirmPending('wallet', wallet)
    await tick()
    assert.equal(tx.requests[0].path, `/v1/transactions/stale-${status}/confirm`)
    tx.requests[0].finish({ status })
    assert.equal((await recovering).status, status)
    assert.equal(
      (await tx.getPending('wallet'))?.intentId ?? null,
      status === 'pending' ? `stale-${status}` : null,
    )
  }
})
