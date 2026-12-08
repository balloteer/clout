import {
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  TransactionInstruction,
  type Signer,
} from '@solana/web3.js'
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import {
  encodeI64,
  encodeMetric,
  encodeSide,
  encodeU32,
  encodeU64,
  hash32,
  publicKey,
  signerWallet,
  u64,
} from './codec.js'
import type { CreatePredictionMarketArgs, PredictionInstructionBundle, PredictionSide } from './types.js'

export const CLOUT_PREDICTIONS_PROGRAM_ID = new PublicKey('A46ZgT3DkV4i7JR3qYA4V53eh8yRAoG6yqDzFLhc4hdV')
const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')

export const INSTRUCTION_DISCRIMINATORS = {
  initializeConfig: Buffer.from([208, 127, 21, 1, 194, 190, 196, 70]),
  createMarket: Buffer.from([103, 226, 97, 235, 200, 188, 251, 254]),
  placePrediction: Buffer.from([79, 46, 195, 197, 50, 91, 88, 229]),
  proposeResolution: Buffer.from([19, 68, 181, 23, 194, 146, 152, 252]),
  finalizeResolution: Buffer.from([191, 74, 94, 214, 45, 150, 152, 125]),
  voidMarket: Buffer.from([243, 175, 46, 124, 95, 101, 39, 69]),
  claim: Buffer.from([62, 198, 214, 193, 213, 159, 108, 210]),
} as const

function program(value?: string | PublicKey): PublicKey {
  return value ? publicKey(value) : CLOUT_PREDICTIONS_PROGRAM_ID
}

export function deriveConfig(programId: string | PublicKey = CLOUT_PREDICTIONS_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('config')], publicKey(programId))[0]
}

export function deriveMarket(
  marketId: string | bigint,
  programId: string | PublicKey = CLOUT_PREDICTIONS_PROGRAM_ID,
): PublicKey {
  const id = publicKey(programId)
  return PublicKey.findProgramAddressSync(
    [Buffer.from('market'), deriveConfig(id).toBuffer(), encodeU64(marketId)],
    id,
  )[0]
}

export function derivePosition(
  market: string | PublicKey,
  identityHash: Uint8Array | string,
  programId: string | PublicKey = CLOUT_PREDICTIONS_PROGRAM_ID,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('position'), publicKey(market).toBuffer(), hash32(identityHash)],
    publicKey(programId),
  )[0]
}

export function deriveVault(
  market: string | PublicKey,
  programId: string | PublicKey = CLOUT_PREDICTIONS_PROGRAM_ID,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('vault'), publicKey(market).toBuffer()],
    publicKey(programId),
  )[0]
}

export function deriveVaultAuthority(
  market: string | PublicKey,
  programId: string | PublicKey = CLOUT_PREDICTIONS_PROGRAM_ID,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('vault-authority'), publicKey(market).toBuffer()],
    publicKey(programId),
  )[0]
}

export function deriveProgramData(programId: string | PublicKey = CLOUT_PREDICTIONS_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync(
    [publicKey(programId).toBuffer()],
    BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
  )[0]
}

export function initializeConfigInstruction(input: {
  admin: string
  resolver: string
  gatekeeper: string
  skrMint: string
  authoritySigner?: Signer
  programId?: string
}): PredictionInstructionBundle {
  const programId = program(input.programId)
  const admin = signerWallet(input.admin)
  const config = deriveConfig(programId)
  return {
    programId,
    config,
    signers: input.authoritySigner ? [input.authoritySigner] : undefined,
    instruction: new TransactionInstruction({
      programId,
      keys: [
        { pubkey: admin, isSigner: true, isWritable: true },
        { pubkey: config, isSigner: false, isWritable: true },
        { pubkey: programId, isSigner: false, isWritable: false },
        { pubkey: deriveProgramData(programId), isSigner: false, isWritable: false },
        { pubkey: publicKey(input.skrMint), isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([
        INSTRUCTION_DISCRIMINATORS.initializeConfig,
        publicKey(input.resolver).toBuffer(),
        publicKey(input.gatekeeper).toBuffer(),
      ]),
    }),
  }
}

export function createMarketInstruction(input: {
  admin: string
  skrMint: string
  marketId: string
  args: CreatePredictionMarketArgs
  authoritySigner?: Signer
  programId?: string
}): PredictionInstructionBundle {
  const programId = program(input.programId)
  const admin = signerWallet(input.admin)
  const config = deriveConfig(programId)
  const market = deriveMarket(input.marketId, programId)
  const vault = deriveVault(market, programId)
  const args = input.args
  const target = u64(args.target)
  const backingThreshold = u64(args.backingThreshold)
  const stakeMin = u64(args.stakeMin)
  const stakeCap = u64(args.stakeCap)
  if (target === 0n || stakeMin === 0n || stakeMin > stakeCap) {
    throw new Error('Target and stake bounds are invalid.')
  }
  const usesBacking = args.metric === 'momentum' || args.metric === 'qualifiedBackers'
  if (usesBacking !== backingThreshold > 0n) throw new Error('Backing threshold does not match metric.')
  return {
    programId,
    config,
    market,
    vault,
    signers: input.authoritySigner ? [input.authoritySigner] : undefined,
    instruction: new TransactionInstruction({
      programId,
      keys: [
        { pubkey: admin, isSigner: true, isWritable: true },
        { pubkey: config, isSigner: false, isWritable: true },
        { pubkey: market, isSigner: false, isWritable: true },
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: deriveVaultAuthority(market, programId), isSigner: false, isWritable: false },
        { pubkey: publicKey(input.skrMint), isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([
        INSTRUCTION_DISCRIMINATORS.createMarket,
        encodeU64(input.marketId),
        signerWallet(args.creatorWallet).toBuffer(),
        hash32(args.creatorIdentityHash),
        hash32(args.postHash),
        hash32(args.rulesHash),
        encodeMetric(args.metric),
        encodeU64(target),
        encodeU64(backingThreshold),
        encodeI64(args.predictionClose),
        encodeI64(args.observationStart),
        encodeI64(args.observationEnd),
        encodeU32(args.finalityGraceSeconds),
        encodeU32(args.challengeDelaySeconds),
        encodeU64(stakeMin),
        encodeU64(stakeCap),
        encodeU32(args.minParticipantsPerSide),
      ]),
    }),
  }
}

export function placePredictionInstruction(input: {
  predictor: string
  gatekeeper: string
  gatekeeperSigner?: Signer
  skrMint: string
  market: string
  identityHash: Uint8Array | string
  side: PredictionSide
  amount: string
  predictorToken?: string
  programId?: string
}): PredictionInstructionBundle {
  const programId = program(input.programId)
  const predictor = signerWallet(input.predictor)
  const market = publicKey(input.market)
  const identityHash = hash32(input.identityHash)
  const position = derivePosition(market, identityHash, programId)
  const vault = deriveVault(market, programId)
  const mint = publicKey(input.skrMint)
  const predictorToken = input.predictorToken
    ? publicKey(input.predictorToken)
    : getAssociatedTokenAddressSync(mint, predictor, false, TOKEN_PROGRAM_ID)
  return {
    programId,
    config: deriveConfig(programId),
    market,
    position,
    vault,
    signers: input.gatekeeperSigner ? [input.gatekeeperSigner] : undefined,
    instruction: new TransactionInstruction({
      programId,
      keys: [
        { pubkey: predictor, isSigner: true, isWritable: true },
        { pubkey: deriveConfig(programId), isSigner: false, isWritable: false },
        { pubkey: publicKey(input.gatekeeper), isSigner: true, isWritable: true },
        { pubkey: market, isSigner: false, isWritable: true },
        { pubkey: position, isSigner: false, isWritable: true },
        { pubkey: predictorToken, isSigner: false, isWritable: true },
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: deriveVaultAuthority(market, programId), isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([
        INSTRUCTION_DISCRIMINATORS.placePrediction,
        identityHash,
        encodeSide(input.side),
        encodeU64(input.amount),
      ]),
    }),
  }
}

export function proposeResolutionInstruction(input: {
  resolver: string
  market: string
  observedValue: string
  evidenceHash: Uint8Array | string
  authoritySigner?: Signer
  programId?: string
}): PredictionInstructionBundle {
  const programId = program(input.programId)
  const market = publicKey(input.market)
  return {
    programId,
    config: deriveConfig(programId),
    market,
    signers: input.authoritySigner ? [input.authoritySigner] : undefined,
    instruction: new TransactionInstruction({
      programId,
      keys: [
        { pubkey: signerWallet(input.resolver), isSigner: true, isWritable: false },
        { pubkey: deriveConfig(programId), isSigner: false, isWritable: false },
        { pubkey: market, isSigner: false, isWritable: true },
      ],
      data: Buffer.concat([
        INSTRUCTION_DISCRIMINATORS.proposeResolution,
        encodeU64(input.observedValue),
        hash32(input.evidenceHash),
      ]),
    }),
  }
}

export function finalizeResolutionInstruction(input: {
  market: string
  programId?: string
}): PredictionInstructionBundle {
  const programId = program(input.programId)
  const market = publicKey(input.market)
  return {
    programId,
    config: deriveConfig(programId),
    market,
    instruction: new TransactionInstruction({
      programId,
      keys: [
        { pubkey: deriveConfig(programId), isSigner: false, isWritable: false },
        { pubkey: market, isSigner: false, isWritable: true },
      ],
      data: INSTRUCTION_DISCRIMINATORS.finalizeResolution,
    }),
  }
}

export function voidMarketInstruction(input: {
  authority: string
  market: string
  evidenceHash: Uint8Array | string
  authoritySigner?: Signer
  programId?: string
}): PredictionInstructionBundle {
  const programId = program(input.programId)
  const market = publicKey(input.market)
  return {
    programId,
    config: deriveConfig(programId),
    market,
    signers: input.authoritySigner ? [input.authoritySigner] : undefined,
    instruction: new TransactionInstruction({
      programId,
      keys: [
        { pubkey: signerWallet(input.authority), isSigner: true, isWritable: false },
        { pubkey: deriveConfig(programId), isSigner: false, isWritable: false },
        { pubkey: market, isSigner: false, isWritable: true },
      ],
      data: Buffer.concat([INSTRUCTION_DISCRIMINATORS.voidMarket, hash32(input.evidenceHash)]),
    }),
  }
}

export function claimInstruction(input: {
  owner: string
  skrMint: string
  market: string
  identityHash: Uint8Array | string
  ownerToken?: string
  programId?: string
}): PredictionInstructionBundle {
  const programId = program(input.programId)
  const owner = signerWallet(input.owner)
  const market = publicKey(input.market)
  const mint = publicKey(input.skrMint)
  const position = derivePosition(market, input.identityHash, programId)
  const vault = deriveVault(market, programId)
  return {
    programId,
    config: deriveConfig(programId),
    market,
    position,
    vault,
    instruction: new TransactionInstruction({
      programId,
      keys: [
        { pubkey: owner, isSigner: true, isWritable: true },
        { pubkey: deriveConfig(programId), isSigner: false, isWritable: false },
        { pubkey: market, isSigner: false, isWritable: true },
        { pubkey: position, isSigner: false, isWritable: true },
        {
          pubkey: input.ownerToken
            ? publicKey(input.ownerToken)
            : getAssociatedTokenAddressSync(mint, owner, false, TOKEN_PROGRAM_ID),
          isSigner: false,
          isWritable: true,
        },
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: deriveVaultAuthority(market, programId), isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data: INSTRUCTION_DISCRIMINATORS.claim,
    }),
  }
}
