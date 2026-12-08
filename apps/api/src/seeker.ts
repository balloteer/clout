import { getSeekerGenesisTokens } from '@solana-mobile/skr-genesis-token'
import { address, createSolanaRpc, type Address } from '@solana/kit'

const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
export interface SeekerVerifier {
  check(wallet: string): Promise<{ hasSGT: boolean; mintAddress: string | null }>
}

type TokenLookup = (wallet: Address, signal: AbortSignal) => Promise<{ mint: Address }[]>

/** Read-only mainnet verifier. It never builds or submits a mainnet transaction. */
export class MainnetSeekerVerifier implements SeekerVerifier {
  readonly rpc: ReturnType<typeof createSolanaRpc>
  constructor(
    rpcUrl: string,
    private readonly overrides: {
      genesisHash?: () => Promise<string>
      tokens?: TokenLookup
    } = {},
  ) {
    this.rpc = createSolanaRpc(rpcUrl)
  }
  async check(wallet: string) {
    const signal = AbortSignal.timeout(15000)
    const genesis = this.overrides.genesisHash
      ? await this.overrides.genesisHash()
      : await this.rpc.getGenesisHash().send({ abortSignal: signal })
    if (genesis !== MAINNET_GENESIS) throw new Error('Seeker verification requires mainnet RPC.')
    const owner = address(wallet)
    const tokens = this.overrides.tokens
      ? await this.overrides.tokens(owner, signal)
      : await getSeekerGenesisTokens(this.rpc, owner, {
          commitment: 'finalized',
          abortSignal: signal,
        })
    const mintAddress = tokens[0]?.mint?.toString() ?? null
    return { hasSGT: mintAddress !== null, mintAddress }
  }
}
