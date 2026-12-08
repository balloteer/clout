import assert from 'node:assert/strict'
import test from 'node:test'
import { Keypair } from '@solana/web3.js'
import { MINT_SIZE, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { ACCOUNT_DISCRIMINATORS, PredictionClient, PredictionCodecError } from '../src/index.js'

function client(timeout = 15_000) {
  return new PredictionClient({
    cluster: 'devnet',
    rpcUrl: 'https://api.devnet.solana.com',
    skrMint: Keypair.generate().publicKey.toBase58(),
    rpcTimeoutMs: timeout,
  })
}

test('successful devnet genesis verification is cached', async () => {
  const subject = client()
  let calls = 0
  subject.connection.getGenesisHash = async () => {
    calls += 1
    return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
  }
  const guard = Reflect.get(subject, 'guardDevnet') as () => Promise<void>
  await guard.call(subject)
  await guard.call(subject)
  assert.equal(calls, 1)
})

test('failed genesis verification is not cached', async () => {
  const subject = client()
  let calls = 0
  subject.connection.getGenesisHash = async () => {
    calls += 1
    return calls === 1 ? 'mainnet' : 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
  }
  const guard = Reflect.get(subject, 'guardDevnet') as () => Promise<void>
  await assert.rejects(guard.call(subject), { code: 'WRONG_NETWORK' })
  await guard.call(subject)
  assert.equal(calls, 2)
})

test('mutable config market counter is fetched again for sequential market creation', async () => {
  const subject = client()
  subject.connection.getGenesisHash = async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
  const admin = Keypair.generate().publicKey
  const resolver = Keypair.generate().publicKey
  const gatekeeper = Keypair.generate().publicKey
  let counter = 0n
  let calls = 0
  subject.connection.getAccountInfo = async () => {
    calls += 1
    const value = Buffer.alloc(8)
    value.writeBigUInt64LE(counter++)
    return {
      data: Buffer.concat([
        ACCOUNT_DISCRIMINATORS.config,
        admin.toBuffer(),
        resolver.toBuffer(),
        gatekeeper.toBuffer(),
        subject.skrMint.toBuffer(),
        TOKEN_PROGRAM_ID.toBuffer(),
        value,
        Buffer.from([255]),
      ]),
      executable: false,
      lamports: 1,
      owner: subject.programId,
      rentEpoch: 0,
    }
  }
  assert.equal((await subject.readConfig('finalized')).marketCounter, '0')
  assert.equal((await subject.readConfig('finalized')).marketCounter, '1')
  assert.equal(calls, 2)
})

test('RPC fetches abort at the configured deadline', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
        once: true,
      })
    })) as typeof fetch
  try {
    const subject = client(10)
    const started = Date.now()
    await assert.rejects(subject.connection.getGenesisHash())
    assert.ok(Date.now() - started < 1_000)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('unknown market versions fail closed before state is used', async () => {
  const subject = client()
  subject.connection.getGenesisHash = async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
  const data = Buffer.alloc(400)
  ACCOUNT_DISCRIMINATORS.market.copy(data)
  data[8] = 2
  subject.connection.getAccountInfo = async () => ({
    data,
    executable: false,
    lamports: 1,
    owner: subject.programId,
    rentEpoch: 0,
  })
  await assert.rejects(subject.readMarket(Keypair.generate().publicKey.toBase58()), (error: unknown) => {
    return error instanceof PredictionCodecError && error.code === 'UNSUPPORTED_MARKET_VERSION'
  })
})

test('Test SKR mint decimals are read from the canonical mint and cached', async () => {
  const subject = client()
  subject.connection.getGenesisHash = async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
  subject.readConfig = async () => ({}) as never
  let calls = 0
  const data = Buffer.alloc(MINT_SIZE)
  data[44] = 6
  data[45] = 1
  subject.connection.getAccountInfo = async () => {
    calls += 1
    return {
      data,
      executable: false,
      lamports: 1,
      owner: TOKEN_PROGRAM_ID,
      rentEpoch: 0,
    }
  }
  assert.equal(await subject.readSkrMintDecimals(), 6)
  assert.equal(await subject.readSkrMintDecimals(), 6)
  assert.equal(calls, 1)
})

test('unsupported Test SKR mint decimals fail closed and are not cached', async () => {
  const subject = client()
  subject.connection.getGenesisHash = async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
  subject.readConfig = async () => ({}) as never
  let calls = 0
  subject.connection.getAccountInfo = async () => {
    calls += 1
    const data = Buffer.alloc(MINT_SIZE)
    data[44] = calls === 1 ? 10 : 9
    data[45] = 1
    return {
      data,
      executable: false,
      lamports: 1,
      owner: TOKEN_PROGRAM_ID,
      rentEpoch: 0,
    }
  }
  await assert.rejects(subject.readSkrMintDecimals(), { code: 'UNSUPPORTED_MINT_DECIMALS' })
  assert.equal(await subject.readSkrMintDecimals(), 9)
  assert.equal(calls, 2)
})
