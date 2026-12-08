import { test } from 'node:test'
import assert from 'node:assert/strict'
import { address } from '@solana/kit'
import { Keypair } from '@solana/web3.js'
import { MainnetSeekerVerifier } from '../src/seeker.js'

const mainnet = async () => '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
const owner = Keypair.generate().publicKey.toBase58()
const first = address(Keypair.generate().publicKey.toBase58())
const second = address(Keypair.generate().publicKey.toBase58())

test('SGT verification uses the first officially sorted held mint', async () => {
  const verifier = new MainnetSeekerVerifier('https://mainnet.invalid', {
    genesisHash: mainnet,
    tokens: async () => [{ mint: first }, { mint: second }],
  })
  assert.deepEqual(await verifier.check(owner), { hasSGT: true, mintAddress: first })
})

test('wallet without a currently-held official SGT is ineligible', async () => {
  const verifier = new MainnetSeekerVerifier('https://mainnet.invalid', {
    genesisHash: mainnet,
    tokens: async () => [],
  })
  assert.deepEqual(await verifier.check(owner), { hasSGT: false, mintAddress: null })
})

test('SGT RPC outage and wrong network remain unavailable rather than ineligible', async () => {
  const wrong = new MainnetSeekerVerifier('https://devnet.invalid', {
    genesisHash: async () => 'devnet',
    tokens: async () => [],
  })
  await assert.rejects(wrong.check(owner), /mainnet/)
  const offline = new MainnetSeekerVerifier('https://mainnet.invalid', {
    genesisHash: async () => {
      throw new Error('RPC offline')
    },
    tokens: async () => [],
  })
  await assert.rejects(offline.check(owner), /RPC offline/)
})
