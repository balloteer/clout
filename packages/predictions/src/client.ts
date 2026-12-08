import {
  ComputeBudgetProgram,
  Connection,
  Message,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
  type Commitment,
  type FetchFn,
  type Signer,
} from '@solana/web3.js'
import { TOKEN_PROGRAM_ID, getMint } from '@solana/spl-token'
import bs58 from 'bs58'
import {
  PredictionCodecError,
  decodeConfig,
  decodeMarket,
  decodePosition,
  hash32,
  publicKey,
  signerWallet,
  u64,
} from './codec.js'
import {
  CLOUT_PREDICTIONS_PROGRAM_ID,
  claimInstruction,
  createMarketInstruction,
  deriveConfig,
  deriveMarket,
  derivePosition,
  finalizeResolutionInstruction,
  initializeConfigInstruction,
  placePredictionInstruction,
  proposeResolutionInstruction,
  voidMarketInstruction,
} from './instructions.js'
import type {
  CreatePredictionMarketArgs,
  PredictionClientConfig,
  PredictionConfigAccount,
  PredictionInstructionBundle,
  PredictionMarketAccount,
  PredictionPositionAccount,
  PredictionReconciliation,
  PredictionSide,
  PredictionTransactionEnvelope,
} from './types.js'

const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
const MAX_PRIORITY_FEE_MICROLAMPORTS = 100_000n

function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new PredictionCodecError('ACCOUNT_NOT_FOUND', message)
  return value
}

function sameBoundMessage(actual: { serialize(): Uint8Array }, expectedBase64: string): boolean {
  const actualBase64 = Buffer.from(actual.serialize()).toString('base64')
  if (actualBase64 === expectedBase64) return true
  if (!(actual instanceof Message)) return false
  let expected: Message
  try {
    expected = Message.from(Buffer.from(expectedBase64, 'base64'))
  } catch {
    return false
  }
  if (
    actual.recentBlockhash !== expected.recentBlockhash ||
    actual.header.numRequiredSignatures !== expected.header.numRequiredSignatures ||
    actual.header.numReadonlySignedAccounts !== expected.header.numReadonlySignedAccounts ||
    actual.header.numReadonlyUnsignedAccounts !== expected.header.numReadonlyUnsignedAccounts ||
    actual.accountKeys.length !== expected.accountKeys.length ||
    actual.instructions.length !== expected.instructions.length ||
    actual.accountKeys.some((address, index) => !address.equals(expected.accountKeys[index]))
  ) {
    return false
  }
  return actual.instructions.every((instruction, index) => {
    const persisted = expected.instructions[index]
    if (
      !persisted ||
      instruction.programIdIndex !== persisted.programIdIndex ||
      instruction.accounts.length !== persisted.accounts.length ||
      instruction.accounts.some((account, accountIndex) => account !== persisted.accounts[accountIndex])
    ) {
      return false
    }
    if (instruction.data === persisted.data) return true
    if (!actual.accountKeys[instruction.programIdIndex]?.equals(ComputeBudgetProgram.programId)) return false
    const signedData = Buffer.from(bs58.decode(instruction.data))
    const persistedData = Buffer.from(bs58.decode(persisted.data))
    return (
      signedData.length === 9 &&
      persistedData.length === 9 &&
      signedData[0] === 3 &&
      persistedData[0] === 3 &&
      signedData.readBigUInt64LE(1) <= MAX_PRIORITY_FEE_MICROLAMPORTS
    )
  })
}

export class PredictionClient {
  readonly connection: Connection
  readonly programId: PublicKey
  readonly skrMint: PublicKey
  private readonly priorityFee: number
  private devnetVerification?: Promise<void>
  private skrMintDecimals?: Promise<number>

  constructor(config: PredictionClientConfig) {
    if (config.cluster !== 'devnet') {
      throw new PredictionCodecError('UNSUPPORTED_CLUSTER', 'Prediction markets are devnet-only.')
    }
    let rpcUrl: URL
    try {
      rpcUrl = new URL(config.rpcUrl)
    } catch {
      throw new PredictionCodecError('INVALID_RPC', 'A devnet HTTPS RPC URL is required.')
    }
    if (rpcUrl.protocol !== 'https:' || rpcUrl.username || rpcUrl.password) {
      throw new PredictionCodecError('INVALID_RPC', 'A credential-free HTTPS RPC URL is required.')
    }
    this.programId = config.programId ? publicKey(config.programId) : CLOUT_PREDICTIONS_PROGRAM_ID
    this.skrMint = publicKey(config.skrMint)
    this.priorityFee = config.priorityFeeMicroLamports ?? 1_000
    if (!Number.isInteger(this.priorityFee) || this.priorityFee < 0 || this.priorityFee > 100_000) {
      throw new PredictionCodecError('INVALID_PRIORITY_FEE', 'Priority fee must be 0–100000 micro-lamports.')
    }
    const timeoutMs = config.rpcTimeoutMs ?? 15_000
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
      throw new PredictionCodecError('INVALID_RPC_TIMEOUT', 'RPC timeout must be 1–60000 milliseconds.')
    }
    const transport = config.fetch ?? globalThis.fetch
    const timedFetch: FetchFn = async (input, init) => {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), timeoutMs)
      const signals = [controller.signal, init?.signal].filter(
        (signal): signal is AbortSignal => signal !== undefined && signal !== null,
      )
      try {
        return await transport(input, {
          ...init,
          signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals),
        })
      } finally {
        clearTimeout(timeout)
      }
    }
    this.connection = new Connection(rpcUrl.toString(), {
      commitment: 'confirmed',
      fetch: timedFetch,
      disableRetryOnRateLimit: true,
      confirmTransactionInitialTimeout: timeoutMs,
    })
  }

  private async guardDevnet(): Promise<void> {
    if (!this.devnetVerification) {
      this.devnetVerification = (async () => {
        if ((await this.connection.getGenesisHash()) !== DEVNET_GENESIS_HASH) {
          throw new PredictionCodecError('WRONG_NETWORK', 'RPC is not Solana devnet.')
        }
      })().catch((error: unknown) => {
        this.devnetVerification = undefined
        throw error
      })
    }
    return this.devnetVerification
  }

  private async account(address: PublicKey, commitment: Commitment): Promise<Buffer> {
    await this.guardDevnet()
    const account = required(
      await this.connection.getAccountInfo(address, commitment),
      `Prediction account ${address.toBase58()} does not exist.`,
    )
    if (!account.owner.equals(this.programId)) {
      throw new PredictionCodecError('INVALID_ACCOUNT_OWNER', 'Prediction account has the wrong owner.')
    }
    return account.data
  }

  async readConfig(commitment: Commitment = 'confirmed'): Promise<PredictionConfigAccount> {
    const address = deriveConfig(this.programId)
    const result = decodeConfig(address, await this.account(address, commitment))
    if (result.skrMint !== this.skrMint.toBase58() || result.tokenProgram !== TOKEN_PROGRAM_ID.toBase58()) {
      throw new PredictionCodecError(
        'INVALID_CONFIG',
        'Prediction config does not use standard SPL Test SKR.',
      )
    }
    return result
  }

  async readSkrMintDecimals(commitment: Commitment = 'finalized'): Promise<number> {
    await this.guardDevnet()
    await this.readConfig(commitment)
    if (!this.skrMintDecimals) {
      this.skrMintDecimals = getMint(this.connection, this.skrMint, commitment, TOKEN_PROGRAM_ID)
        .then((mint) => {
          if (!Number.isInteger(mint.decimals) || mint.decimals < 0 || mint.decimals > 9) {
            throw new PredictionCodecError(
              'UNSUPPORTED_MINT_DECIMALS',
              'Test SKR mint decimals must be between 0 and 9.',
            )
          }
          return mint.decimals
        })
        .catch((error: unknown) => {
          this.skrMintDecimals = undefined
          throw error
        })
    }
    return this.skrMintDecimals
  }

  async readMarket(market: string, commitment: Commitment = 'confirmed'): Promise<PredictionMarketAccount> {
    const address = publicKey(market)
    const result = decodeMarket(address, await this.account(address, commitment))
    if (result.version !== 1) {
      throw new PredictionCodecError('UNSUPPORTED_MARKET_VERSION', 'Unsupported prediction market version.')
    }
    if (result.config !== deriveConfig(this.programId).toBase58()) {
      throw new PredictionCodecError('INVALID_MARKET', 'Market belongs to another config.')
    }
    if (!deriveMarket(result.marketId, this.programId).equals(address)) {
      throw new PredictionCodecError('INVALID_MARKET', 'Market is not the canonical PDA.')
    }
    return result
  }

  async readPosition(input: {
    market: string
    identityHash: Uint8Array | string
    commitment?: Commitment
  }): Promise<PredictionPositionAccount | null> {
    const address = derivePosition(input.market, input.identityHash, this.programId)
    await this.guardDevnet()
    const account = await this.connection.getAccountInfo(address, input.commitment ?? 'confirmed')
    if (!account) return null
    if (!account.owner.equals(this.programId)) {
      throw new PredictionCodecError('INVALID_ACCOUNT_OWNER', 'Position account has the wrong owner.')
    }
    const result = decodePosition(address, account.data)
    if (result.market !== publicKey(input.market).toBase58()) {
      throw new PredictionCodecError('INVALID_POSITION', 'Position belongs to another market.')
    }
    return result
  }

  async listPositionsByMarket(
    market: string,
    commitment: Commitment = 'finalized',
  ): Promise<PredictionPositionAccount[]> {
    await this.guardDevnet()
    const marketAddress = publicKey(market)
    const accounts = await this.connection.getProgramAccounts(this.programId, {
      commitment,
      filters: [{ dataSize: 117 }, { memcmp: { offset: 8, bytes: marketAddress.toBase58() } }],
    })
    return accounts.map(({ pubkey, account }) => {
      if (!account.owner.equals(this.programId)) {
        throw new PredictionCodecError('INVALID_ACCOUNT_OWNER', 'Position has the wrong owner.')
      }
      const position = decodePosition(pubkey, account.data)
      if (position.market !== marketAddress.toBase58()) {
        throw new PredictionCodecError('INVALID_POSITION', 'Position filter returned another market.')
      }
      return position
    })
  }

  async buildCreateMarket(input: {
    admin: string
    adminSigner?: Signer
    marketId: string
    args: CreatePredictionMarketArgs
  }): Promise<PredictionTransactionEnvelope> {
    const config = await this.readConfig('finalized')
    if (config.admin !== signerWallet(input.admin).toBase58()) {
      throw new PredictionCodecError('INVALID_ADMIN', 'Wallet does not match the onchain admin.')
    }
    if (config.marketCounter !== u64(input.marketId).toString()) {
      throw new PredictionCodecError('INVALID_MARKET_ID', 'Market ID is not the next onchain counter.')
    }
    const mintDecimals = await this.readSkrMintDecimals('finalized')
    const maximumStake = 100n * 10n ** BigInt(mintDecimals)
    if (u64(input.args.stakeCap) > maximumStake) {
      throw new PredictionCodecError('STAKE_CAP_TOO_HIGH', 'Stake cap exceeds 100 SKR.')
    }
    const bundle = createMarketInstruction({
      ...input,
      authoritySigner: input.adminSigner,
      skrMint: this.skrMint.toBase58(),
      programId: this.programId.toBase58(),
    })
    return this.envelope(bundle, input.admin)
  }

  async buildPlacePrediction(input: {
    predictor: string
    gatekeeperSigner: Signer
    market: string
    identityHash: Uint8Array | string
    side: PredictionSide
    amount: string
    predictorToken?: string
  }): Promise<PredictionTransactionEnvelope> {
    const config = await this.readConfig()
    const market = await this.readMarket(input.market)
    const amount = u64(input.amount)
    if (amount < BigInt(market.stakeMin) || amount > BigInt(market.stakeCap)) {
      throw new PredictionCodecError('INVALID_STAKE', 'Stake is outside the market bounds.')
    }
    if (input.gatekeeperSigner.publicKey.toBase58() !== config.gatekeeper) {
      throw new PredictionCodecError('INVALID_GATEKEEPER', 'Signer does not match the onchain gatekeeper.')
    }
    const bundle = placePredictionInstruction({
      ...input,
      amount: amount.toString(),
      gatekeeper: config.gatekeeper,
      gatekeeperSigner: input.gatekeeperSigner,
      skrMint: this.skrMint.toBase58(),
      programId: this.programId.toBase58(),
    })
    return this.envelope(bundle, config.gatekeeper, input.predictor)
  }

  async buildInitializeConfig(input: {
    adminSigner: Signer
    resolver: string
    gatekeeper: string
  }): Promise<PredictionTransactionEnvelope> {
    const admin = input.adminSigner.publicKey.toBase58()
    return this.envelope(
      initializeConfigInstruction({
        admin,
        resolver: input.resolver,
        gatekeeper: input.gatekeeper,
        skrMint: this.skrMint.toBase58(),
        authoritySigner: input.adminSigner,
        programId: this.programId.toBase58(),
      }),
      admin,
    )
  }

  async buildClaim(input: {
    owner: string
    gatekeeperSigner: Signer
    market: string
    identityHash: Uint8Array | string
    ownerToken?: string
  }): Promise<PredictionTransactionEnvelope> {
    const config = await this.readConfig()
    if (input.gatekeeperSigner.publicKey.toBase58() !== config.gatekeeper) {
      throw new PredictionCodecError('INVALID_GATEKEEPER', 'Signer does not match the onchain gatekeeper.')
    }
    const bundle = claimInstruction({
      ...input,
      skrMint: this.skrMint.toBase58(),
      programId: this.programId.toBase58(),
    })
    return this.envelope({ ...bundle, signers: [input.gatekeeperSigner] }, config.gatekeeper, input.owner)
  }

  async buildProposeResolution(input: {
    resolverSigner: Signer
    market: string
    observedValue: string
    evidenceHash: Uint8Array | string
  }): Promise<PredictionTransactionEnvelope> {
    const market = await this.readMarket(input.market, 'finalized')
    if (input.resolverSigner.publicKey.toBase58() !== market.resolver) {
      throw new PredictionCodecError('INVALID_RESOLVER', 'Signer does not match the frozen resolver.')
    }
    return this.envelope(
      proposeResolutionInstruction({
        ...input,
        resolver: market.resolver,
        authoritySigner: input.resolverSigner,
        programId: this.programId.toBase58(),
      }),
      market.resolver,
    )
  }

  async buildFinalizeResolution(input: {
    payer: string
    market: string
  }): Promise<PredictionTransactionEnvelope> {
    return this.envelope(
      finalizeResolutionInstruction({ market: input.market, programId: this.programId.toBase58() }),
      input.payer,
    )
  }

  async buildVoidMarket(input: {
    authoritySigner: Signer
    market: string
    evidenceHash: Uint8Array | string
  }): Promise<PredictionTransactionEnvelope> {
    await this.readConfig('finalized')
    await this.readMarket(input.market, 'finalized')
    const authority = input.authoritySigner.publicKey.toBase58()
    return this.envelope(
      voidMarketInstruction({
        ...input,
        authority,
        authoritySigner: input.authoritySigner,
        programId: this.programId.toBase58(),
      }),
      authority,
    )
  }

  async envelope(
    bundle: PredictionInstructionBundle,
    payer: string,
    owner = payer,
  ): Promise<PredictionTransactionEnvelope> {
    await this.guardDevnet()
    const feePayer = signerWallet(payer)
    const intentOwner = signerWallet(owner)
    const allowed = new Set(
      [this.programId, TOKEN_PROGRAM_ID, SystemProgram.programId, ComputeBudgetProgram.programId].map((key) =>
        key.toBase58(),
      ),
    )
    if (!allowed.has(bundle.instruction.programId.toBase58())) {
      throw new PredictionCodecError('UNEXPECTED_PROGRAM', 'Instruction targets an unexpected program.')
    }
    const lifetime = await this.connection.getLatestBlockhash('confirmed')
    const transaction = new Transaction()
    transaction.feePayer = feePayer
    transaction.recentBlockhash = lifetime.blockhash
    transaction.lastValidBlockHeight = lifetime.lastValidBlockHeight
    transaction.add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: this.priorityFee }),
      bundle.instruction,
    )
    const simulate = async () => {
      const result = await this.connection.simulateTransaction(
        new VersionedTransaction(transaction.compileMessage()),
        { sigVerify: false, commitment: 'confirmed' },
      )
      if (result.value.err) {
        throw new PredictionCodecError(
          'SIMULATION_FAILED',
          `Prediction transaction simulation failed: ${JSON.stringify(result.value.err)}`,
        )
      }
      return result
    }
    const estimate = await simulate()
    const consumed = required(estimate.value.unitsConsumed, 'RPC did not return compute usage.')
    transaction.instructions[0] = ComputeBudgetProgram.setComputeUnitLimit({
      units: Math.min(1_400_000, Math.ceil(consumed * 1.15) + 1_000),
    })
    const simulation = await simulate()
    if (bundle.signers?.length) transaction.partialSign(...bundle.signers)
    return {
      transactionBase64: transaction
        .serialize({ requireAllSignatures: false, verifySignatures: false })
        .toString('base64'),
      messageBase64: transaction.serializeMessage().toString('base64'),
      blockhash: lifetime.blockhash,
      lastValidBlockHeight: lifetime.lastValidBlockHeight,
      owner: intentOwner.toBase58(),
      cluster: 'devnet',
      simulation: {
        unitsConsumed: simulation.value.unitsConsumed ?? null,
        slot: simulation.context.slot,
      },
    }
  }

  async reconcile(input: {
    signature: string
    transaction: PredictionTransactionEnvelope
  }): Promise<PredictionReconciliation> {
    await this.guardDevnet()
    const { signature, transaction } = input
    if (!/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(signature)) {
      throw new PredictionCodecError('INVALID_SIGNATURE', 'Invalid Solana transaction signature.')
    }
    if (transaction.cluster !== 'devnet') {
      throw new PredictionCodecError('WRONG_NETWORK', 'Transaction intent is not devnet.')
    }
    const result = await this.connection.getTransaction(signature, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    })
    if (!result) {
      const [status, height] = await Promise.all([
        this.connection.getSignatureStatuses([signature], { searchTransactionHistory: true }),
        this.connection.getBlockHeight('confirmed'),
      ])
      const value = status.value[0]
      if (
        value?.err &&
        (value.confirmationStatus === 'confirmed' || value.confirmationStatus === 'finalized')
      ) {
        return { status: 'failed', signature, error: value.err }
      }
      if (value) return { status: 'pending', signature }
      return { status: height > transaction.lastValidBlockHeight ? 'expired' : 'pending', signature }
    }
    if (!sameBoundMessage(result.transaction.message, transaction.messageBase64)) {
      throw new PredictionCodecError(
        'TRANSACTION_MISMATCH',
        'Signature does not belong to the persisted prediction intent.',
      )
    }
    const meta = required(result.meta, 'Confirmed transaction metadata is unavailable.')
    if (meta.err) return { status: 'failed', signature, error: meta.err }
    const deltas: Record<string, bigint> = {}
    for (const balance of meta.preTokenBalances ?? []) {
      if (balance.owner === transaction.owner) {
        deltas[balance.mint] = (deltas[balance.mint] ?? 0n) - BigInt(balance.uiTokenAmount.amount)
      }
    }
    for (const balance of meta.postTokenBalances ?? []) {
      if (balance.owner === transaction.owner) {
        deltas[balance.mint] = (deltas[balance.mint] ?? 0n) + BigInt(balance.uiTokenAmount.amount)
      }
    }
    return {
      status: 'confirmed',
      signature,
      slot: result.slot,
      blockTime: result.blockTime ?? null,
      feeLamports: String(meta.fee),
      tokenDeltas: Object.fromEntries(
        Object.entries(deltas).map(([mint, amount]) => [mint, amount.toString()]),
      ),
    }
  }

  async reconcileAndRead(input: {
    signature: string
    transaction: PredictionTransactionEnvelope
    market: string
    identityHash?: Uint8Array | string
  }): Promise<{
    reconciliation: PredictionReconciliation
    market?: PredictionMarketAccount
    position?: PredictionPositionAccount | null
  }> {
    const reconciliation = await this.reconcile(input)
    if (reconciliation.status !== 'confirmed') return { reconciliation }
    const [market, position] = await Promise.all([
      this.readMarket(input.market, 'finalized'),
      input.identityHash
        ? this.readPosition({
            market: input.market,
            identityHash: hash32(input.identityHash),
            commitment: 'finalized',
          })
        : Promise.resolve(undefined),
    ])
    return { reconciliation, market, position }
  }

  async sendAndConfirm(
    envelope: PredictionTransactionEnvelope,
    signers: Signer[],
    commitment: Commitment = 'finalized',
  ): Promise<string> {
    await this.guardDevnet()
    if (envelope.cluster !== 'devnet') {
      throw new PredictionCodecError('WRONG_NETWORK', 'Transaction intent is not devnet.')
    }
    const transaction = Transaction.from(Buffer.from(envelope.transactionBase64, 'base64'))
    if (transaction.serializeMessage().toString('base64') !== envelope.messageBase64) {
      throw new PredictionCodecError(
        'TRANSACTION_MISMATCH',
        'Envelope message does not match its transaction.',
      )
    }
    if (transaction.recentBlockhash !== envelope.blockhash) {
      throw new PredictionCodecError('TRANSACTION_MISMATCH', 'Envelope blockhash does not match.')
    }
    if (signers.length) transaction.partialSign(...signers)
    const signature = await this.connection.sendRawTransaction(
      transaction.serialize({ requireAllSignatures: true, verifySignatures: true }),
      { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 },
    )
    const confirmation = await this.connection.confirmTransaction(
      {
        signature,
        blockhash: envelope.blockhash,
        lastValidBlockHeight: envelope.lastValidBlockHeight,
      },
      commitment,
    )
    if (confirmation.value.err) {
      throw new PredictionCodecError(
        'TRANSACTION_FAILED',
        `Prediction transaction failed: ${JSON.stringify(confirmation.value.err)}`,
      )
    }
    return signature
  }
}
