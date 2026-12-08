import { PublicKey } from '@solana/web3.js'
import type {
  PredictionConfigAccount,
  PredictionMarketAccount,
  PredictionMetric,
  PredictionOutcome,
  PredictionPositionAccount,
  PredictionMarketState,
  PredictionSide,
} from './types.js'

export const U64_MAX = 18_446_744_073_709_551_615n
const I64_MIN = -9_223_372_036_854_775_808n
const I64_MAX = 9_223_372_036_854_775_807n

export const ACCOUNT_DISCRIMINATORS = {
  config: Buffer.from([155, 12, 170, 224, 30, 250, 204, 130]),
  market: Buffer.from([219, 190, 213, 55, 0, 227, 198, 154]),
  position: Buffer.from([170, 188, 143, 228, 122, 64, 247, 208]),
} as const

export class PredictionCodecError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'PredictionCodecError'
  }
}

export function publicKey(value: string | PublicKey): PublicKey {
  try {
    return typeof value === 'string' ? new PublicKey(value) : value
  } catch {
    throw new PredictionCodecError('INVALID_ADDRESS', 'Invalid Solana address.')
  }
}

export function signerWallet(value: string | PublicKey): PublicKey {
  const key = publicKey(value)
  if (!PublicKey.isOnCurve(key.toBytes())) {
    throw new PredictionCodecError('INVALID_WALLET', 'Wallet must be an Ed25519 signing key.')
  }
  return key
}

export function u64(value: string | bigint): bigint {
  if ((typeof value === 'string' && !/^(0|[1-9]\d{0,19})$/.test(value)) || typeof value === 'number') {
    throw new PredictionCodecError('INVALID_U64', 'Value must be a canonical integer string or bigint.')
  }
  const parsed = BigInt(value)
  if (parsed < 0n || parsed > U64_MAX) throw new PredictionCodecError('INVALID_U64', 'Value must fit u64.')
  return parsed
}

export function i64(value: string | bigint): bigint {
  if ((typeof value === 'string' && !/^-?(0|[1-9]\d{0,18})$/.test(value)) || typeof value === 'number') {
    throw new PredictionCodecError('INVALID_I64', 'Value must be a canonical integer string or bigint.')
  }
  const parsed = BigInt(value)
  if (parsed < I64_MIN || parsed > I64_MAX)
    throw new PredictionCodecError('INVALID_I64', 'Value must fit i64.')
  return parsed
}

export function u32(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new PredictionCodecError('INVALID_U32', 'Value must fit u32.')
  }
  return value
}

export function hash32(value: Uint8Array | string): Buffer {
  let bytes: Buffer
  if (typeof value === 'string') {
    if (!/^[0-9a-fA-F]{64}$/.test(value)) {
      throw new PredictionCodecError('INVALID_HASH', 'Hash must be exactly 32 bytes or 64 hex characters.')
    }
    bytes = Buffer.from(value, 'hex')
  } else {
    bytes = Buffer.from(value)
  }
  if (bytes.length !== 32) {
    throw new PredictionCodecError('INVALID_HASH', 'Hash must be exactly 32 bytes.')
  }
  return bytes
}

export function encodeU64(value: string | bigint): Buffer {
  const result = Buffer.alloc(8)
  result.writeBigUInt64LE(u64(value))
  return result
}

export function encodeI64(value: string | bigint): Buffer {
  const result = Buffer.alloc(8)
  result.writeBigInt64LE(i64(value))
  return result
}

export function encodeU32(value: number): Buffer {
  const result = Buffer.alloc(4)
  result.writeUInt32LE(u32(value))
  return result
}

export function encodeMetric(value: PredictionMetric): Buffer {
  const index = ['momentum', 'uniqueLikers', 'uniqueCommenters', 'qualifiedBackers'].indexOf(value)
  if (index < 0) throw new PredictionCodecError('INVALID_METRIC', 'Unknown prediction metric.')
  return Buffer.from([index])
}

export function encodeSide(value: PredictionSide): Buffer {
  if (value !== 'yes' && value !== 'no') throw new PredictionCodecError('INVALID_SIDE', 'Choose yes or no.')
  return Buffer.from([value === 'yes' ? 0 : 1])
}

class Reader {
  private offset = 0

  constructor(private readonly bytes: Buffer) {}

  private take(length: number): Buffer {
    if (this.offset + length > this.bytes.length) {
      throw new PredictionCodecError('INVALID_ACCOUNT_DATA', 'Account data is truncated.')
    }
    const value = this.bytes.subarray(this.offset, this.offset + length)
    this.offset += length
    return value
  }

  discriminator(expected: Buffer): void {
    if (!this.take(8).equals(expected)) {
      throw new PredictionCodecError('WRONG_ACCOUNT_TYPE', 'Anchor account discriminator does not match.')
    }
  }

  key(): string {
    return new PublicKey(this.take(32)).toBase58()
  }

  hash(): string {
    return this.take(32).toString('hex')
  }

  u8(): number {
    return this.take(1)[0]!
  }

  bool(): boolean {
    const value = this.u8()
    if (value > 1) throw new PredictionCodecError('INVALID_ACCOUNT_DATA', 'Invalid boolean encoding.')
    return value === 1
  }

  u16(): number {
    return this.take(2).readUInt16LE()
  }

  u32(): number {
    return this.take(4).readUInt32LE()
  }

  u64(): string {
    return this.take(8).readBigUInt64LE().toString()
  }

  i64(): string {
    return this.take(8).readBigInt64LE().toString()
  }
}

function enumValue<T extends string>(values: readonly T[], index: number, label: string): T {
  const value = values[index]
  if (!value) throw new PredictionCodecError('INVALID_ACCOUNT_DATA', `Invalid ${label} enum.`)
  return value
}

export function decodeConfig(
  address: string | PublicKey,
  data: Buffer | Uint8Array,
): PredictionConfigAccount {
  const reader = new Reader(Buffer.from(data))
  reader.discriminator(ACCOUNT_DISCRIMINATORS.config)
  return {
    address: publicKey(address).toBase58(),
    admin: reader.key(),
    resolver: reader.key(),
    gatekeeper: reader.key(),
    skrMint: reader.key(),
    tokenProgram: reader.key(),
    marketCounter: reader.u64(),
    bump: reader.u8(),
  }
}

export function decodeMarket(
  address: string | PublicKey,
  data: Buffer | Uint8Array,
): PredictionMarketAccount {
  const reader = new Reader(Buffer.from(data))
  reader.discriminator(ACCOUNT_DISCRIMINATORS.market)
  return {
    address: publicKey(address).toBase58(),
    version: reader.u8(),
    config: reader.key(),
    marketId: reader.u64(),
    creatorWallet: reader.key(),
    creatorIdentityHash: reader.hash(),
    postHash: reader.hash(),
    rulesHash: reader.hash(),
    metric: enumValue<PredictionMetric>(
      ['momentum', 'uniqueLikers', 'uniqueCommenters', 'qualifiedBackers'],
      reader.u8(),
      'metric',
    ),
    target: reader.u64(),
    backingThreshold: reader.u64(),
    predictionClose: reader.i64(),
    observationStart: reader.i64(),
    observationEnd: reader.i64(),
    finalityGraceSeconds: reader.u32(),
    challengeDelaySeconds: reader.u32(),
    stakeMin: reader.u64(),
    stakeCap: reader.u64(),
    minParticipantsPerSide: reader.u32(),
    resolver: reader.key(),
    totalYes: reader.u64(),
    totalNo: reader.u64(),
    participantsYes: reader.u32(),
    participantsNo: reader.u32(),
    proposedValue: reader.u64(),
    proposedAt: reader.i64(),
    evidenceHash: reader.hash(),
    state: enumValue<PredictionMarketState>(['open', 'proposed', 'finalized', 'void'], reader.u8(), 'state'),
    outcome: enumValue<PredictionOutcome>(['undecided', 'yes', 'no', 'void'], reader.u8(), 'outcome'),
    winningStakeClaimed: reader.u64(),
    payoutClaimed: reader.u64(),
    bump: reader.u8(),
    vaultBump: reader.u8(),
    vaultAuthorityBump: reader.u8(),
  }
}

export function decodePosition(
  address: string | PublicKey,
  data: Buffer | Uint8Array,
): PredictionPositionAccount {
  const reader = new Reader(Buffer.from(data))
  reader.discriminator(ACCOUNT_DISCRIMINATORS.position)
  return {
    address: publicKey(address).toBase58(),
    market: reader.key(),
    owner: reader.key(),
    identityHash: reader.hash(),
    side: enumValue<PredictionSide>(['yes', 'no'], reader.u8(), 'side'),
    stake: reader.u64(),
    claimed: reader.bool(),
    entryYesBps: reader.u16(),
    bump: reader.u8(),
  }
}
