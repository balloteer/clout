export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface Profile {
  wallet: string
  handle: string
  displayName: string
  bio: string
  avatar: string | null
  seekerVerified: boolean
  reputation: number
}
export interface Post {
  id: string
  creatorWallet: string
  caption: string
  videoUrl: string | null
  thumbnailUrl: string | null
  streamUid: string | null
  status: 'processing' | 'ready' | 'failed'
  createdAt: string
  demo: boolean
  /** Operator catalog visibility only; hidden posts and their trades remain addressable. */
  feedHidden?: boolean
  tags: string[]
  market: { baseMint: string; dbcPool: string } | null
  source?: {
    provider: 'x' | 'fomo' | 'youtube'
    accountHandle: string
    postId: string
    url: string
    publishedAt?: string
  }
}
export interface Comment {
  id: string
  postId: string
  wallet: string
  body: string
  createdAt: string
}
export interface PostSummary {
  creator: Profile | null
  likes: { count: number; liked: boolean }
  commentCount: number
}
export interface Challenge {
  id: string
  address: string
  message: string
  expiresAt: number
}
export interface Session {
  hash: string
  wallet: string
  expiresAt: number
}
export interface Campaign {
  id: string
  symbol: 'SKR'
  mint: string
  amount: string
  maxClaims: number
  enabled: boolean
  authority?: string
  maxSupply?: string
  period?: 'utc-day'
}
export interface Claim {
  id: string
  campaignId: string
  sgtMint: string
  wallet: string
  amount: string
  state: 'reserved' | 'prepared' | 'submitted' | 'finalized' | 'expired' | 'failed'
  signature: string | null
  signedTransaction: string | null
  lastValidBlockHeight: number | null
  createdAt: string
  day?: string
  leaseToken?: string | null
  leaseExpiresAt?: number
  attemptCount?: number
  previousAttempts?: { signature: string; state: 'expired' | 'failed' }[]
}
export interface FaucetBudget {
  baselineSupply: string
  allocatedUnits: string
  maxSupply: string
}
export interface FaucetState {
  day: string
  resetAt: string
  claimsToday: number
  budget: FaucetBudget
  claim: Claim | null
}
export interface IndexedEvent {
  signature: string
  instructionPath: string
  slot: number
  wallet: string
  postId: string
  kind: 'buy' | 'sell'
  baseAmount: string
  quoteAmount: string
  finality: 'confirmed' | 'finalized'
  demoActivity?: boolean
  /** Finalized chain block time, recorded as an ISO timestamp. */
  observedAt?: string | null
  /** SGT identity verified before this intent was built; absent activity is ineligible. */
  sgtMint?: string | null
  /** Finalized mainnet eligibility snapshot taken before the devnet trade was built. */
  identityVerification?: 'verified' | 'ineligible' | 'unavailable'
}
export interface PositionHistory {
  postId: string
  boughtBaseAmount: string
  soldBaseAmount: string
  boughtQuoteAmount: string
  soldQuoteAmount: string
}
export interface TransactionIntent {
  id: string
  wallet: string
  kind: 'trade' | 'launch' | 'fee-claim' | 'migration' | 'tip' | 'prediction-stake' | 'prediction-claim'
  postId: string
  envelope: Record<string, unknown>
  signature: string | null
  state: 'prepared' | 'pending' | 'confirmed' | 'finalized' | 'expired' | 'failed'
  createdAt: string
}

export interface SeekerIdentityBinding {
  wallet: string
  sgtMint: string
  verifiedAt: string
  lastCheckedAt: string
  moderationBlocked: boolean
}

export interface SocialAction {
  sequence: string
  id: string
  postId: string
  wallet: string
  sgtMint: string | null
  kind: 'like' | 'unlike' | 'comment'
  sourceId: string | null
  bodyLength: number | null
  policyVersion: number
  verification: 'verified' | 'ineligible' | 'unavailable'
  createdAt: string
}

export type PredictionMetric = 'momentum' | 'unique_likers' | 'unique_commenters' | 'qualified_backers'
export type PredictionPhase = 'open' | 'observing' | 'proposed' | 'finalized' | 'void'
export type PredictionSide = 'yes' | 'no'
export type PredictionOutcome = PredictionSide | 'void' | null

export interface PredictionMarket {
  id: string
  postId: string
  onchainMarketId: string
  onchainAddress: string
  postHash: string
  rulesHash: string
  rules?: {
    version: 1
    metric: 'momentum' | 'uniqueLikers' | 'uniqueCommenters' | 'qualifiedBackers'
    target: number
    backingThreshold: number
    predictionClose: number
    observationStart: number
    observationEnd: number
    finalityGraceSeconds: number
    challengeDelaySeconds: number
    stakeMin: string
    stakeCap: string
    minParticipantsPerSide: number
    policyVersion: number
    queryVersion: string
    targetCalibration: {
      version: 'clout-target-v1'
      source: string
      metric: 'momentum' | 'uniqueLikers' | 'uniqueCommenters' | 'qualifiedBackers'
      target: number
      expectedValue: number
      lowerBound: number
      upperBound: number
      projectedEligibleAudience: number
      deterministicOffsetBps: number
      baseline: {
        windowSeconds: number
        eligibleAudience: number
        uniqueLikers: number
        uniqueCommenters: number
        qualifiedBackers: number
      }
    }
  }
  creatorWallet: string
  creatorSgtMint: string | null
  creatorIdentityHash: string | null
  title: string
  metric: PredictionMetric
  target: number
  backingThreshold: string
  phase: PredictionPhase
  predictionClosesAt: string
  observationStartsAt: string
  observationEndsAt: string
  finalityGraceEndsAt: string
  challengeEndsAt: string | null
  yesStake: string
  noStake: string
  participantCount: number
  yesParticipants: number
  noParticipants: number
  minParticipantsPerSide: number
  minStake: string
  maxStake: string
  quoteDecimals: number
  demo: boolean
  outcome: PredictionOutcome
  observedValue: number | null
  evidenceHash: string | null
  evidenceComplete: boolean
  postRemoved: boolean
  policyVersion: number
  queryVersion: string
}

export interface SocialIdentitySnapshot {
  sgtMint: string | null
  verification: SocialAction['verification']
}

export interface PredictionPosition {
  marketId: string
  wallet: string
  sgtMint: string
  side: PredictionSide
  stake: string
  entryYesBps: number
  claimable: string
  claimed: boolean
}

export interface PredictionEvidence {
  marketId: string
  onchainMarketId: string
  onchainAddress: string
  postId: string
  postHash: string
  rulesHash: string
  creatorWallet: string
  creatorSgtMint: string | null
  creatorIdentityHash: string | null
  metric: PredictionMetric
  target: number
  backingThreshold: string
  observationStartsAt: string
  observationEndsAt: string
  policyVersion: number
  queryVersion: string
  quoteDecimals: number
  baselineValue: 0
  observedValue: number
  uniqueLikers: number
  uniqueCommenters: number
  qualifiedBackers: number
  yesParticipants: number
  noParticipants: number
  minParticipantsPerSide: number
  eligibleIdentityCount: number
  excludedIdentityCount: number
  finalizedBackingEvents: { signature: string; instructionPath: string; slot: number }[]
  coverageComplete: boolean
  voidReasons: string[]
  outcome: Exclude<PredictionOutcome, null>
  evidenceHash: string
  canonicalJson: string
}
export interface Repository {
  healthCheck(): Promise<void>
  putChallenge(challenge: Challenge): Promise<void>
  consumeChallenge(id: string, now: number): Promise<Challenge | null>
  putSession(session: Session): Promise<void>
  getSession(hash: string, now: number): Promise<Session | null>
  revokeSession(hash: string): Promise<void>
  ensureProfile(wallet: string): Promise<Profile>
  getProfile(wallet: string): Promise<Profile | null>
  listProfiles(): Promise<Profile[]>
  saveProfile(profile: Profile): Promise<void>
  /** Returns the durable mint-keyed policy applied to the current wallet binding. */
  bindSeekerIdentity(binding: SeekerIdentityBinding): Promise<SeekerIdentityBinding>
  clearSeekerIdentity(wallet: string, checkedAt: string): Promise<void>
  getSeekerIdentity(wallet: string): Promise<SeekerIdentityBinding | null>
  listPosts(options?: { includeHidden?: boolean }): Promise<Post[]>
  getPostSummaries(postIds: string[], wallet?: string): Promise<Record<string, PostSummary>>
  listOwnPosts(wallet: string): Promise<Post[]>
  listProcessingUploads(limit: number, after?: { createdAt: string; id: string }): Promise<Post[]>
  claimProcessingUploads(limit: number): Promise<Post[]>
  getPost(id: string): Promise<Post | null>
  insertPost(post: Post): Promise<void>
  updateStream(
    uid: string,
    status: Post['status'],
    videoUrl: string | null,
    thumbnailUrl: string | null,
  ): Promise<boolean>
  listComments(postId: string): Promise<Comment[]>
  addComment(comment: Comment, identity?: SocialIdentitySnapshot): Promise<void>
  setLike(postId: string, wallet: string, liked: boolean, identity?: SocialIdentitySnapshot): Promise<void>
  likes(postId: string, wallet?: string): Promise<{ count: number; liked: boolean }>
  setFollow(wallet: string, target: string, following: boolean): Promise<void>
  following(wallet: string): Promise<string[]>
  getCampaign(id: string): Promise<Campaign | null>
  putCampaign(campaign: Campaign): Promise<void>
  listClaims(campaignId: string): Promise<Claim[]>
  reserveClaim(campaign: Campaign, sgtMint: string, wallet: string): Promise<Claim>
  getFaucetBudget(campaignId: string): Promise<FaucetBudget | null>
  registerFaucetBudget(campaign: Campaign, baselineSupply: string): Promise<void>
  getFaucetState(campaignId: string, wallet?: string): Promise<FaucetState>
  reserveFaucetClaim(campaignId: string, wallet: string): Promise<Claim>
  listPendingClaims(campaignId: string, afterId?: string): Promise<Claim[]>
  getClaim(id: string): Promise<Claim | null>
  acquireClaim(id: string, now: number): Promise<Claim | null>
  saveClaim(claim: Claim, leaseToken: string): Promise<boolean>
  releaseClaim(id: string, leaseToken: string): Promise<void>
  ingest(
    events: IndexedEvent[],
    checkpoint: { source: string; signature: string; slot: number },
  ): Promise<void>
  reconcile(signature: string, status: 'finalized' | 'dropped'): Promise<void>
  getEvents(wallet: string): Promise<IndexedEvent[]>
  getPositionHistory(wallet: string): Promise<PositionHistory[]>
  getPostEvents(postId: string): Promise<IndexedEvent[]>
  listPredictionEvents(postId: string, startsAt: string, endsAt: string): Promise<IndexedEvent[]>
  putIntent(intent: TransactionIntent): Promise<void>
  getIntent(id: string): Promise<TransactionIntent | null>
  getActiveLaunch(postId: string): Promise<TransactionIntent | null>
  getActivePredictionIntent(postId: string, sgtMint: string): Promise<TransactionIntent | null>
  /** Stable ID-keyset page used to recover directly broadcast prediction positions. */
  listPredictionStakeIntents(
    postId: string,
    marketId: string,
    afterId: string,
    limit: number,
  ): Promise<TransactionIntent[]>
  /** True only for evidence-relevant trades created before the frozen observation cutoff. */
  hasUnsettledPredictionTrades(postId: string, createdBefore: string): Promise<boolean>
  listUnsettledIntents(): Promise<TransactionIntent[]>
  updateIntent(id: string, state: TransactionIntent['state'], signature: string | null): Promise<boolean>
  registerIntentSignature(id: string, wallet: string, signature: string): Promise<TransactionIntent | null>
  attachMarket(postId: string, market: NonNullable<Post['market']>): Promise<void>
  listSocialActions(postId: string, endsAt: string): Promise<SocialAction[]>
  putPredictionMarket(market: PredictionMarket): Promise<void>
  getPredictionMarket(id: string): Promise<PredictionMarket | null>
  getPredictionMarketForPost(postId: string): Promise<PredictionMarket | null>
  listPredictionMarkets(): Promise<PredictionMarket[]>
  listPredictionMarketsForPosts(postIds: string[]): Promise<PredictionMarket[]>
  listDuePredictionMarkets(now: string): Promise<PredictionMarket[]>
  putPredictionPosition(position: PredictionPosition): Promise<void>
  getPredictionPosition(id: string, wallet: string): Promise<PredictionPosition | null>
  getPredictionPositionForIdentity(id: string, sgtMint: string): Promise<PredictionPosition | null>
  listPredictionPositions(id: string): Promise<PredictionPosition[]>
  listWalletPredictionPositions(wallet: string): Promise<PredictionPosition[]>
  putPredictionEvidence(evidence: PredictionEvidence): Promise<void>
  getPredictionEvidence(id: string): Promise<PredictionEvidence | null>
  putQuote(id: string, value: Record<string, unknown>): Promise<void>
  getQuote(id: string): Promise<Record<string, unknown> | null>
  close(): Promise<void>
}

export const newProfile = (wallet: string): Profile => ({
  wallet,
  handle: `${wallet.slice(0, 4)}…${wallet.slice(-4)}`,
  displayName: 'New seeker',
  bio: '',
  avatar: null,
  seekerVerified: false,
  reputation: 0,
})
