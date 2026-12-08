import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Keypair, PublicKey, SYSVAR_RENT_PUBKEY, SystemProgram } from '@solana/web3.js'
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import {
  ACCOUNT_DISCRIMINATORS,
  CLOUT_PREDICTIONS_PROGRAM_ID,
  INSTRUCTION_DISCRIMINATORS,
  claimInstruction,
  createMarketInstruction,
  deriveConfig,
  deriveMarket,
  derivePosition,
  deriveProgramData,
  deriveVault,
  deriveVaultAuthority,
  finalizeResolutionInstruction,
  initializeConfigInstruction,
  placePredictionInstruction,
  proposeResolutionInstruction,
  voidMarketInstruction,
} from '../src/index.js'

type Idl = {
  instructions: {
    name: string
    discriminator: number[]
    accounts: { name: string; writable?: boolean; signer?: boolean }[]
  }[]
  accounts: { name: string; discriminator: number[] }[]
}

const bytes32 = (byte: number) => Buffer.alloc(32, byte)
const leU64 = (value: bigint) => {
  const result = Buffer.alloc(8)
  result.writeBigUInt64LE(value)
  return result
}
const leI64 = (value: bigint) => {
  const result = Buffer.alloc(8)
  result.writeBigInt64LE(value)
  return result
}
const leU32 = (value: number) => {
  const result = Buffer.alloc(4)
  result.writeUInt32LE(value)
  return result
}

async function idl(): Promise<Idl> {
  return JSON.parse(
    await readFile(new URL('../idl/clout_predictions.json', import.meta.url), 'utf8'),
  ) as Idl
}

test('every instruction discriminator matches the generated Anchor 1.x IDL', async () => {
  const payer = Keypair.generate()
  const resolver = Keypair.generate()
  const gatekeeper = Keypair.generate()
  const mint = Keypair.generate().publicKey.toBase58()
  const market = Keypair.generate().publicKey.toBase58()
  const identity = bytes32(4)
  const createMarket = createMarketInstruction({
    admin: payer.publicKey.toBase58(),
    skrMint: mint,
    marketId: '0',
    args: {
      creatorWallet: payer.publicKey.toBase58(),
      creatorIdentityHash: bytes32(1),
      postHash: bytes32(2),
      rulesHash: bytes32(3),
      metric: 'uniqueLikers',
      target: '10',
      backingThreshold: '0',
      predictionClose: '100',
      observationStart: '100',
      observationEnd: '200',
      finalityGraceSeconds: 60,
      challengeDelaySeconds: 61,
      stakeMin: '1',
      stakeCap: '100',
      minParticipantsPerSide: 2,
    },
  })
  const bundles = {
    initialize_config: initializeConfigInstruction({
      admin: payer.publicKey.toBase58(),
      resolver: resolver.publicKey.toBase58(),
      gatekeeper: gatekeeper.publicKey.toBase58(),
      skrMint: mint,
    }),
    create_market: createMarket,
    place_prediction: placePredictionInstruction({
      predictor: payer.publicKey.toBase58(),
      gatekeeper: gatekeeper.publicKey.toBase58(),
      skrMint: mint,
      market,
      identityHash: identity,
      side: 'yes',
      amount: '1',
    }),
    propose_resolution: proposeResolutionInstruction({
      resolver: resolver.publicKey.toBase58(),
      market,
      observedValue: '11',
      evidenceHash: bytes32(5),
    }),
    finalize_resolution: finalizeResolutionInstruction({ market }),
    void_market: voidMarketInstruction({
      authority: resolver.publicKey.toBase58(),
      market,
      evidenceHash: bytes32(6),
    }),
    claim: claimInstruction({
      owner: payer.publicKey.toBase58(),
      skrMint: mint,
      market,
      identityHash: identity,
    }),
  }
  const builders = Object.fromEntries(
    Object.entries(bundles).map(([name, bundle]) => [name, bundle.instruction]),
  ) as Record<keyof typeof bundles, (typeof bundles)[keyof typeof bundles]['instruction']>
  const generated = await idl()
  for (const instruction of generated.instructions) {
    const built = builders[instruction.name as keyof typeof builders]
    assert.ok(built, `missing SDK builder for ${instruction.name}`)
    assert.deepEqual([...built.data.subarray(0, 8)], instruction.discriminator)
    assert.equal(built.keys.length, instruction.accounts.length, `${instruction.name} account count`)
    instruction.accounts.forEach((account, index) => {
      assert.equal(built.keys[index]?.isSigner, account.signer === true, `${instruction.name}.${account.name} signer`)
      assert.equal(
        built.keys[index]?.isWritable,
        account.writable === true,
        `${instruction.name}.${account.name} writable`,
      )
    })
  }
  assert.equal(Object.keys(builders).length, generated.instructions.length)
  assert.deepEqual(
    [...INSTRUCTION_DISCRIMINATORS.proposeResolution],
    generated.instructions.find(({ name }) => name === 'propose_resolution')?.discriminator,
  )
  assert.deepEqual(
    [...INSTRUCTION_DISCRIMINATORS.voidMarket],
    generated.instructions.find(({ name }) => name === 'void_market')?.discriminator,
  )

  const createdMarket = deriveMarket('0')
  const expectedAccounts = {
    initialize_config: [
      payer.publicKey,
      deriveConfig(),
      CLOUT_PREDICTIONS_PROGRAM_ID,
      deriveProgramData(),
      new PublicKey(mint),
      TOKEN_PROGRAM_ID,
      SystemProgram.programId,
    ],
    create_market: [
      payer.publicKey,
      deriveConfig(),
      createdMarket,
      deriveVault(createdMarket),
      deriveVaultAuthority(createdMarket),
      new PublicKey(mint),
      TOKEN_PROGRAM_ID,
      SystemProgram.programId,
      SYSVAR_RENT_PUBKEY,
    ],
    place_prediction: [
      payer.publicKey,
      deriveConfig(),
      gatekeeper.publicKey,
      new PublicKey(market),
      derivePosition(market, identity),
      getAssociatedTokenAddressSync(
        new PublicKey(mint),
        payer.publicKey,
      ),
      deriveVault(market),
      deriveVaultAuthority(market),
      new PublicKey(mint),
      TOKEN_PROGRAM_ID,
      SystemProgram.programId,
    ],
    propose_resolution: [resolver.publicKey, deriveConfig(), new PublicKey(market)],
    finalize_resolution: [deriveConfig(), new PublicKey(market)],
    void_market: [resolver.publicKey, deriveConfig(), new PublicKey(market)],
    claim: [
      payer.publicKey,
      deriveConfig(),
      new PublicKey(market),
      derivePosition(market, identity),
      getAssociatedTokenAddressSync(new PublicKey(mint), payer.publicKey),
      deriveVault(market),
      deriveVaultAuthority(market),
      new PublicKey(mint),
      TOKEN_PROGRAM_ID,
    ],
  }
  for (const [name, accounts] of Object.entries(expectedAccounts)) {
    assert.deepEqual(
      builders[name as keyof typeof builders].keys.map(({ pubkey }) => pubkey.toBase58()),
      accounts.map((pubkey) => pubkey.toBase58()),
      `${name} account order`,
    )
  }

  const expectedData = {
    initialize_config: Buffer.concat([
      INSTRUCTION_DISCRIMINATORS.initializeConfig,
      resolver.publicKey.toBuffer(),
      gatekeeper.publicKey.toBuffer(),
    ]),
    create_market: Buffer.concat([
      INSTRUCTION_DISCRIMINATORS.createMarket,
      leU64(0n),
      payer.publicKey.toBuffer(),
      bytes32(1),
      bytes32(2),
      bytes32(3),
      Buffer.from([1]),
      leU64(10n),
      leU64(0n),
      leI64(100n),
      leI64(100n),
      leI64(200n),
      leU32(60),
      leU32(61),
      leU64(1n),
      leU64(100n),
      leU32(2),
    ]),
    place_prediction: Buffer.concat([
      INSTRUCTION_DISCRIMINATORS.placePrediction,
      identity,
      Buffer.from([0]),
      leU64(1n),
    ]),
    propose_resolution: Buffer.concat([
      INSTRUCTION_DISCRIMINATORS.proposeResolution,
      leU64(11n),
      bytes32(5),
    ]),
    finalize_resolution: INSTRUCTION_DISCRIMINATORS.finalizeResolution,
    void_market: Buffer.concat([INSTRUCTION_DISCRIMINATORS.voidMarket, bytes32(6)]),
    claim: INSTRUCTION_DISCRIMINATORS.claim,
  }
  for (const [name, data] of Object.entries(expectedData)) {
    assert.deepEqual(builders[name as keyof typeof builders].data, data, `${name} full data`)
  }
})

test('every account discriminator matches the generated Anchor 1.x IDL', async () => {
  const generated = await idl()
  const constants = {
    Config: ACCOUNT_DISCRIMINATORS.config,
    Market: ACCOUNT_DISCRIMINATORS.market,
    Position: ACCOUNT_DISCRIMINATORS.position,
  }
  for (const account of generated.accounts) {
    assert.deepEqual([...constants[account.name as keyof typeof constants]], account.discriminator)
  }
  assert.equal(Object.keys(constants).length, generated.accounts.length)
})
