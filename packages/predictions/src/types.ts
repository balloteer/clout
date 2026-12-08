import type { FetchFn, PublicKey, Signer, TransactionInstruction } from '@solana/web3.js'

export type PredictionMetric = 'momentum' | 'uniqueLikers' | 'uniqueCommenters' | 'qualifiedBackers'
export type PredictionSide = 'yes' | 'no'
export type PredictionMarketState = 'open' | 'proposed' | 'finalized' | 'void'
export type PredictionOutcome = 'undecided' | 'yes' | 'no' | 'void'

export interface PredictionConfigAccount {
  address: string
  admin: string
  resolver: string
  gatekeeper: string
  skrMint: string
  tokenProgram: string
  marketCounter: string
  bump: number
}

export interface PredictionMarketAccount {
  address: string
  version: number
  config: string
  marketId: string
  creatorWallet: string
  creatorIdentityHash: string
  postHash: string
  rulesHash: string
  metric: PredictionMetric
  target: string
  backingThreshold: string
  predictionClose: string
  observationStart: string
  observationEnd: string
  finalityGraceSeconds: number
  challengeDelaySeconds: number
  stakeMin: string
  stakeCap: string
  minParticipantsPerSide: number
  resolver: string
  totalYes: string
  totalNo: string
  participantsYes: number
  participantsNo: number
  proposedValue: string
  proposedAt: string
  evidenceHash: string
  state: PredictionMarketState
  outcome: PredictionOutcome
  winningStakeClaimed: string
  payoutClaimed: string
  bump: number
  vaultBump: number
  vaultAuthorityBump: number
}

export interface PredictionPositionAccount {
  address: string
  market: string
  owner: string
  identityHash: string
  side: PredictionSide
  stake: string
  claimed: boolean
  entryYesBps: number
  bump: number
}

export interface CreatePredictionMarketArgs {
  creatorWallet: string
  creatorIdentityHash: Uint8Array | string
  postHash: Uint8Array | string
  rulesHash: Uint8Array | string
  metric: PredictionMetric
  target: string
  backingThreshold: string
  predictionClose: string
  observationStart: string
  observationEnd: string
  finalityGraceSeconds: number
  challengeDelaySeconds: number
  stakeMin: string
  stakeCap: string
  minParticipantsPerSide: number
}

export interface PredictionTransactionEnvelope {
  transactionBase64: string
  messageBase64: string
  blockhash: string
  lastValidBlockHeight: number
  owner: string
  cluster: 'devnet'
  simulation: { unitsConsumed: number | null; slot: number }
}

export type PredictionReconciliation =
  | { status: 'pending' | 'expired'; signature: string }
  | { status: 'failed'; signature: string; error: unknown }
  | {
      status: 'confirmed'
      signature: string
      slot: number
      blockTime: number | null
      feeLamports: string
      tokenDeltas: Record<string, string>
    }

export interface PredictionInstructionBundle {
  instruction: TransactionInstruction
  programId: PublicKey
  config: PublicKey
  market?: PublicKey
  position?: PublicKey
  vault?: PublicKey
  signers?: Signer[]
}

export interface PredictionClientConfig {
  cluster: 'devnet'
  rpcUrl: string
  skrMint: string
  programId?: string
  priorityFeeMicroLamports?: number
  rpcTimeoutMs?: number
  /** Optional transport hook for controlled bootstrap pacing and tests. */
  fetch?: FetchFn
}
