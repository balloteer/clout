import assert from 'node:assert/strict'
import test from 'node:test'
import { Keypair, Transaction } from '@solana/web3.js'
import { PredictionClient, type PredictionConfigAccount, type PredictionMarketAccount } from '../src/index.js'

const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'

function subject() {
  const client = new PredictionClient({
    cluster: 'devnet',
    rpcUrl: 'https://api.devnet.solana.com',
    skrMint: Keypair.generate().publicKey.toBase58(),
  })
  client.connection.getGenesisHash = async () => devnetGenesis
  client.connection.getLatestBlockhash = async () => ({
    blockhash: Keypair.generate().publicKey.toBase58(),
    lastValidBlockHeight: 123,
  })
  client.connection.simulateTransaction = (async () => ({
    context: { slot: 1 },
    value: { err: null, logs: [], accounts: null, unitsConsumed: 10_000 },
  })) as never
  return client
}

function config(client: PredictionClient, gatekeeper: Keypair): PredictionConfigAccount {
  return {
    address: Keypair.generate().publicKey.toBase58(),
    admin: Keypair.generate().publicKey.toBase58(),
    resolver: Keypair.generate().publicKey.toBase58(),
    gatekeeper: gatekeeper.publicKey.toBase58(),
    skrMint: client.skrMint.toBase58(),
    tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    marketCounter: '0',
    bump: 1,
  }
}

function signature(transaction: Transaction, signer: Keypair) {
  return transaction.signatures.find(({ publicKey }) => publicKey.equals(signer.publicKey))?.signature
}

test('prediction stake is gatekeeper funded and partially signed while preserving the owner signer', async () => {
  const client = subject()
  const gatekeeper = Keypair.generate()
  const predictor = Keypair.generate()
  const marketAddress = Keypair.generate().publicKey.toBase58()
  client.readConfig = async () => config(client, gatekeeper)
  client.readMarket = async () => ({ stakeMin: '1', stakeCap: '100' }) as PredictionMarketAccount

  const envelope = await client.buildPlacePrediction({
    predictor: predictor.publicKey.toBase58(),
    gatekeeperSigner: gatekeeper,
    market: marketAddress,
    identityHash: '1'.repeat(64),
    side: 'yes',
    amount: '10',
  })
  const transaction = Transaction.from(Buffer.from(envelope.transactionBase64, 'base64'))
  assert.ok(transaction.feePayer?.equals(gatekeeper.publicKey))
  assert.equal(envelope.owner, predictor.publicKey.toBase58())
  assert.ok(signature(transaction, gatekeeper))
  assert.equal(signature(transaction, predictor), null)
  assert.equal(transaction.instructions.at(-1)?.keys[2]?.isWritable, true)
  assert.equal(transaction.verifySignatures(false), true)
})

test('claim fee is gatekeeper funded without weakening the required owner signature', async () => {
  const client = subject()
  const gatekeeper = Keypair.generate()
  const owner = Keypair.generate()
  client.readConfig = async () => config(client, gatekeeper)

  const envelope = await client.buildClaim({
    owner: owner.publicKey.toBase58(),
    gatekeeperSigner: gatekeeper,
    market: Keypair.generate().publicKey.toBase58(),
    identityHash: '2'.repeat(64),
  })
  const transaction = Transaction.from(Buffer.from(envelope.transactionBase64, 'base64'))
  assert.ok(transaction.feePayer?.equals(gatekeeper.publicKey))
  assert.equal(envelope.owner, owner.publicKey.toBase58())
  assert.ok(signature(transaction, gatekeeper))
  assert.equal(signature(transaction, owner), null)
  assert.equal(transaction.instructions.at(-1)?.keys[0]?.isSigner, true)
  assert.equal(transaction.verifySignatures(false), true)

  await assert.rejects(
    client.buildClaim({
      owner: owner.publicKey.toBase58(),
      gatekeeperSigner: Keypair.generate(),
      market: Keypair.generate().publicKey.toBase58(),
      identityHash: '3'.repeat(64),
    }),
    { code: 'INVALID_GATEKEEPER' },
  )
})
