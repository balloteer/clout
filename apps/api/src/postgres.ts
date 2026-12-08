import postgres from 'postgres'
import { randomUUID } from 'node:crypto'
import { databaseTls } from '../../../scripts/db-tls.mjs'
import {
  ApiError,
  newProfile,
  type Campaign,
  type Challenge,
  type Claim,
  type FaucetBudget,
  type FaucetState,
  type Comment,
  type IndexedEvent,
  type Post,
  type PostSummary,
  type PositionHistory,
  type PredictionEvidence,
  type PredictionMarket,
  type PredictionPosition,
  type Profile,
  type Repository,
  type SeekerIdentityBinding,
  type Session,
  type SocialAction,
  type SocialIdentitySnapshot,
  type TransactionIntent,
} from './domain.js'

// Server connection to Supabase's session pooler; no credentials reach the app.
export class PostgresRepository implements Repository {
  readonly sql: ReturnType<typeof postgres>
  constructor(url: string) {
    // postgres.js supports max_pipeline at runtime but 3.4.7 omits it from its Options type.
    const options = {
      max: 5,
      max_pipeline: 1,
      prepare: false,
      ssl: databaseTls(url, { allowLocal: true }),
      idle_timeout: 20,
      connect_timeout: 10,
    }
    this.sql = postgres(url, options)
  }
  async healthCheck() {
    await this.sql`select 1`
  }
  async putChallenge(challenge: Challenge) {
    await this
      .sql`insert into private.wallet_challenges (id, address, message, expires_at) values (${challenge.id}, ${challenge.address}, ${challenge.message}, ${new Date(challenge.expiresAt)})`
  }
  async consumeChallenge(id: string, now: number): Promise<Challenge | null> {
    const rows = await this
      .sql`delete from private.wallet_challenges where id = ${id} returning id, address, message, expires_at`
    const row = rows[0]
    if (!row || new Date(row.expires_at).getTime() <= now) return null
    return {
      id: row.id,
      address: row.address,
      message: row.message,
      expiresAt: new Date(row.expires_at).getTime(),
    }
  }
  async putSession(session: Session) {
    await this
      .sql`insert into private.wallet_sessions (token_hash, wallet, expires_at) values (${session.hash}, ${session.wallet}, ${new Date(session.expiresAt)})`
  }
  async getSession(hash: string, now: number): Promise<Session | null> {
    const [row] = await this
      .sql`select token_hash, wallet, expires_at from private.wallet_sessions where token_hash = ${hash} and expires_at > ${new Date(now)}`
    return row
      ? { hash: row.token_hash, wallet: row.wallet, expiresAt: new Date(row.expires_at).getTime() }
      : null
  }
  async revokeSession(hash: string) {
    await this.sql`delete from private.wallet_sessions where token_hash = ${hash}`
  }
  async ensureProfile(wallet: string): Promise<Profile> {
    const profile = newProfile(wallet)
    await this
      .sql`insert into public.profiles (wallet, data) values (${wallet}, ${this.sql.json(profile as unknown as postgres.JSONValue)}) on conflict (wallet) do nothing`
    return (await this.getProfile(wallet))!
  }
  async getProfile(wallet: string): Promise<Profile | null> {
    const [row] = await this.sql`select data from public.profiles where wallet = ${wallet}`
    return row?.data ?? null
  }
  async listProfiles(): Promise<Profile[]> {
    return (await this.sql`select data from public.profiles order by created_at desc limit 100`).map(
      (row) => row.data,
    )
  }
  async saveProfile(profile: Profile) {
    await this
      .sql`update public.profiles set data = ${this.sql.json(profile as unknown as postgres.JSONValue)} where wallet = ${profile.wallet}`
  }
  async bindSeekerIdentity(binding: SeekerIdentityBinding) {
    return this.sql.begin(async (sql) => {
      const prior = await sql`select wallet from private.seeker_identities
        where sgt_mint = ${binding.sgtMint} or wallet = ${binding.wallet} for update`
      const [record] = await sql`insert into private.seeker_identity_records
        (sgt_mint, first_verified_at, moderation_blocked, data)
        values (${binding.sgtMint}, ${binding.verifiedAt}, ${binding.moderationBlocked},
          ${sql.json(binding as unknown as postgres.JSONValue)})
        on conflict (sgt_mint) do update set
          moderation_blocked = private.seeker_identity_records.moderation_blocked
            or excluded.moderation_blocked,
          data = private.seeker_identity_records.data || jsonb_build_object(
            'moderationBlocked',
            private.seeker_identity_records.moderation_blocked or excluded.moderation_blocked
          )
        returning first_verified_at, moderation_blocked`
      const canonical: SeekerIdentityBinding = {
        ...binding,
        verifiedAt: new Date(record.first_verified_at).toISOString(),
        moderationBlocked: record.moderation_blocked,
      }
      await sql`insert into private.seeker_identity_checks
        (wallet, sgt_mint, verified, checked_at, data)
        values (${binding.wallet}, ${binding.sgtMint}, true, ${binding.lastCheckedAt},
          ${sql.json(canonical as unknown as postgres.JSONValue)})`
      await sql`delete from private.seeker_identities
        where sgt_mint = ${binding.sgtMint} or wallet = ${binding.wallet}`
      await sql`insert into private.seeker_identities
        (sgt_mint, wallet, verified_at, last_checked_at, data)
        values (${binding.sgtMint}, ${binding.wallet}, ${canonical.verifiedAt}, ${binding.lastCheckedAt},
          ${sql.json(canonical as unknown as postgres.JSONValue)})`
      const displaced = prior.map((row) => row.wallet).filter((wallet) => wallet !== binding.wallet)
      if (displaced.length)
        await sql`update public.profiles set data = data || '{"seekerVerified":false}'::jsonb
          where wallet = any(${displaced}::text[])`
      return canonical
    })
  }
  async clearSeekerIdentity(wallet: string, checkedAt: string) {
    await this.sql.begin(async (sql) => {
      await sql`insert into private.seeker_identity_checks
        (wallet, sgt_mint, verified, checked_at, data)
        values (${wallet}, null, false, ${checkedAt},
          ${sql.json({ wallet, sgtMint: null, verified: false, checkedAt })})`
      await sql`delete from private.seeker_identities where wallet = ${wallet}`
      await sql`update public.profiles set data = data || '{"seekerVerified":false}'::jsonb
        where wallet = ${wallet}`
    })
  }
  async getSeekerIdentity(wallet: string): Promise<SeekerIdentityBinding | null> {
    const [row] = await this.sql`select data from private.seeker_identities where wallet = ${wallet}`
    return row?.data ?? null
  }
  async listPosts(options?: { includeHidden?: boolean }): Promise<Post[]> {
    return (
      await this.sql`select data from public.posts where status = 'ready' and
        (${options?.includeHidden === true} or data->'feedHidden' is distinct from 'true'::jsonb)
        order by created_at desc limit 100`
    ).map((row) => row.data)
  }
  async getPostSummaries(postIds: string[], wallet = ''): Promise<Record<string, PostSummary>> {
    if (postIds.length > 100) throw new Error('Post summary batch exceeds the feed limit.')
    if (!postIds.length) return {}
    const rows = await this.sql`select p.id, creator.data as creator,
      reaction.total as like_count, coalesce(reaction.liked, false) as liked,
      (select count(*)::int from (select 1 from public.comments c where c.post_id = p.id limit 100) comments) as comment_count
      from public.posts p
      left join public.profiles creator on creator.wallet = p.creator_wallet
      left join lateral (
        select count(*)::int as total, bool_or(l.wallet = ${wallet}) as liked
        from public.likes l where l.post_id = p.id
      ) reaction on true
      where p.id = any(${postIds}::text[])`
    return Object.fromEntries(
      rows.map((row) => [
        row.id,
        {
          creator: row.creator ?? null,
          likes: { count: row.like_count, liked: row.liked },
          commentCount: row.comment_count,
        },
      ]),
    )
  }
  async listOwnPosts(wallet: string): Promise<Post[]> {
    return (
      await this
        .sql`select data from public.posts where creator_wallet = ${wallet} order by created_at desc limit 100`
    ).map((row) => row.data)
  }
  async listProcessingUploads(limit: number, after?: { createdAt: string; id: string }): Promise<Post[]> {
    const rows = after
      ? await this.sql`select data from public.posts
          where status = 'processing' and stream_uid is not null and not (data ? 'source')
            and (created_at, id) > (${after.createdAt}::timestamptz, ${after.id})
          order by created_at asc, id asc limit ${limit}`
      : await this.sql`select data from public.posts
          where status = 'processing' and stream_uid is not null and not (data ? 'source')
          order by created_at asc, id asc limit ${limit}`
    return rows.map((row) => row.data)
  }
  async claimProcessingUploads(limit: number): Promise<Post[]> {
    const rows = await this.sql`with candidates as (
        select p.id
        from public.posts p
        left join private.upload_recovery_checks c on c.post_id = p.id
        where p.status = 'processing' and p.stream_uid is not null and not (p.data ? 'source')
        order by c.checked_at asc nulls first, p.created_at asc, p.id asc
        for update of p skip locked
        limit ${limit}
      ), claimed as (
        insert into private.upload_recovery_checks (post_id, checked_at)
        select id, now() from candidates
        on conflict (post_id) do update set checked_at = excluded.checked_at
        returning post_id
      )
      select p.data from public.posts p join claimed c on c.post_id = p.id`
    return rows.map((row) => row.data)
  }
  async getPost(id: string): Promise<Post | null> {
    const [row] = await this.sql`select data from public.posts where id = ${id}`
    return row?.data ?? null
  }
  async insertPost(post: Post) {
    await this
      .sql`insert into public.posts (id, creator_wallet, stream_uid, status, data, created_at) values (${post.id}, ${post.creatorWallet}, ${post.streamUid}, ${post.status}, ${this.sql.json(post as unknown as postgres.JSONValue)}, ${post.createdAt})`
  }
  async updateStream(
    uid: string,
    status: Post['status'],
    videoUrl: string | null,
    thumbnailUrl: string | null,
  ) {
    const rows = await this
      .sql`update public.posts set status = ${status}, data = data || ${this.sql.json({ status, videoUrl, thumbnailUrl })}
        where stream_uid = ${uid} and (
          status = 'processing' or (
            status = ${status}
            and data->>'videoUrl' is not distinct from ${videoUrl}
            and data->>'thumbnailUrl' is not distinct from ${thumbnailUrl}
          )
        ) returning id`
    return rows.length > 0
  }
  async listComments(postId: string): Promise<Comment[]> {
    return (
      await this
        .sql`select data from public.comments where post_id = ${postId} order by created_at desc limit 100`
    ).map((row) => row.data)
  }
  async addComment(comment: Comment, identitySnapshot?: SocialIdentitySnapshot) {
    await this.sql.begin(async (sql) => {
      await sql`insert into public.comments (id, post_id, wallet, data, created_at)
        values (${comment.id}, ${comment.postId}, ${comment.wallet},
          ${sql.json(comment as unknown as postgres.JSONValue)}, ${comment.createdAt})`
      const [identity] =
        identitySnapshot === undefined
          ? await sql`select sgt_mint from private.seeker_identities
            where wallet = ${comment.wallet} and coalesce((data->>'moderationBlocked')::boolean, false) = false`
          : []
      const action: SocialAction = {
        sequence: '0',
        id: randomUUID(),
        postId: comment.postId,
        wallet: comment.wallet,
        sgtMint: identitySnapshot === undefined ? (identity?.sgt_mint ?? null) : identitySnapshot.sgtMint,
        kind: 'comment',
        sourceId: comment.id,
        bodyLength: [...comment.body].length,
        policyVersion: 1,
        verification: identitySnapshot?.verification ?? (identity ? 'verified' : 'ineligible'),
        createdAt: comment.createdAt,
      }
      await sql`insert into private.social_actions
        (id, post_id, wallet, sgt_mint, kind, source_id, body_length, policy_version,
          verification_status, created_at, data)
        values (${action.id}, ${action.postId}, ${action.wallet}, ${action.sgtMint}, ${action.kind},
          ${action.sourceId}, ${action.bodyLength}, ${action.policyVersion}, ${action.verification}, ${action.createdAt},
          ${sql.json(action as unknown as postgres.JSONValue)})`
    })
  }
  async setLike(postId: string, wallet: string, liked: boolean, identitySnapshot?: SocialIdentitySnapshot) {
    await this.sql.begin(async (sql) => {
      const changed = liked
        ? await sql`insert into public.likes (post_id, wallet) values (${postId}, ${wallet})
            on conflict do nothing returning post_id`
        : await sql`delete from public.likes where post_id = ${postId} and wallet = ${wallet}
            returning post_id`
      if (!changed.length) return
      const [identity] =
        identitySnapshot === undefined
          ? await sql`select sgt_mint from private.seeker_identities
            where wallet = ${wallet} and coalesce((data->>'moderationBlocked')::boolean, false) = false`
          : []
      const action: SocialAction = {
        sequence: '0',
        id: randomUUID(),
        postId,
        wallet,
        sgtMint: identitySnapshot === undefined ? (identity?.sgt_mint ?? null) : identitySnapshot.sgtMint,
        kind: liked ? 'like' : 'unlike',
        sourceId: null,
        bodyLength: null,
        policyVersion: 1,
        verification: identitySnapshot?.verification ?? (identity ? 'verified' : 'ineligible'),
        createdAt: new Date().toISOString(),
      }
      await sql`insert into private.social_actions
        (id, post_id, wallet, sgt_mint, kind, source_id, body_length, policy_version,
          verification_status, created_at, data)
        values (${action.id}, ${action.postId}, ${action.wallet}, ${action.sgtMint}, ${action.kind},
          null, null, ${action.policyVersion}, ${action.verification}, ${action.createdAt},
          ${sql.json(action as unknown as postgres.JSONValue)})`
    })
  }
  async likes(postId: string, wallet = '') {
    const [row] = await this
      .sql`select count(*)::int as count, coalesce(bool_or(wallet = ${wallet}), false) as liked from public.likes where post_id = ${postId}`
    return { count: row.count as number, liked: row.liked as boolean }
  }
  async setFollow(wallet: string, target: string, following: boolean) {
    if (following)
      await this
        .sql`insert into public.follows (wallet, target_wallet) values (${wallet}, ${target}) on conflict do nothing`
    else await this.sql`delete from public.follows where wallet = ${wallet} and target_wallet = ${target}`
  }
  async following(wallet: string): Promise<string[]> {
    return (await this.sql`select target_wallet from public.follows where wallet = ${wallet}`).map(
      (row) => row.target_wallet,
    )
  }
  async getCampaign(id: string): Promise<Campaign | null> {
    const [row] = await this.sql`select data from private.campaigns where id = ${id}`
    return row?.data ?? null
  }
  async putCampaign(campaign: Campaign) {
    await this.sql.begin(async (sql) => {
      await sql`select pg_advisory_xact_lock(hashtext('clout:campaign-registration'))`
      const [pending] =
        await sql`select id from private.reward_claims where campaign_id <> ${campaign.id} and data->>'state' <> 'finalized' and not (data->>'state' = 'failed' and coalesce((data->>'attemptCount')::int, 0) >= 3) limit 1`
      if (pending) throw new Error('A previous campaign still has unresolved reward claims.')
      await sql`insert into private.campaigns (id, data) values (${campaign.id}, ${sql.json(campaign as unknown as postgres.JSONValue)}) on conflict do nothing`
      const [existing] = await sql`select data from private.campaigns where id = ${campaign.id}`
      if (
        !existing ||
        Object.keys(campaign).some((key) => existing.data[key] !== campaign[key as keyof Campaign])
      )
        throw new Error('Campaign configuration cannot change under the same ID.')
      await sql`update private.campaigns set data = data || jsonb_build_object('active', id = ${campaign.id})`
    })
  }
  async listClaims(campaignId: string): Promise<Claim[]> {
    return (
      await this
        .sql`select data from private.reward_claims where campaign_id = ${campaignId} order by created_at limit 10000`
    ).map((row) => row.data)
  }
  async acquireClaim(id: string, now: number): Promise<Claim | null> {
    const patch = { leaseToken: randomUUID(), leaseExpiresAt: now + 90000 }
    const [row] = await this
      .sql`update private.reward_claims set data = data || ${this.sql.json(patch)} where id = ${id} and data->>'state' not in ('finalized', 'expired') and coalesce((data->>'leaseExpiresAt')::bigint, 0) <= ${now} returning data`
    return row?.data ?? null
  }
  async saveClaim(claim: Claim, leaseToken: string) {
    const rows = await this
      .sql`update private.reward_claims set data = ${this.sql.json(claim as unknown as postgres.JSONValue)} where id = ${claim.id} and data->>'leaseToken' = ${leaseToken} and data->>'state' <> 'finalized' returning id`
    return rows.length === 1
  }
  async releaseClaim(id: string, leaseToken: string) {
    await this
      .sql`update private.reward_claims set data = data || '{"leaseToken":null,"leaseExpiresAt":0}'::jsonb where id = ${id} and data->>'leaseToken' = ${leaseToken}`
  }
  async reserveClaim(campaign: Campaign, sgtMint: string, wallet: string): Promise<Claim> {
    return this.sql.begin(async (sql) => {
      await sql`select pg_advisory_xact_lock(hashtext('clout:campaign-registration'))`
      const [locked] = await sql`select data from private.campaigns where id = ${campaign.id} for update`
      if (locked?.data.period === 'utc-day') throw new Error('Daily faucet reservation required.')
      if (!locked?.data.enabled || locked.data.active !== true)
        throw new ApiError(503, 'CAMPAIGN_DISABLED', 'This reward campaign is not active.')
      const [existing] =
        await sql`select data from private.reward_claims where campaign_id = ${campaign.id} and (sgt_mint = ${sgtMint} or wallet = ${wallet})`
      if (existing) {
        if (existing.data.wallet !== wallet)
          throw new ApiError(409, 'ALREADY_CLAIMED', 'This Seeker has already reserved this reward.')
        return existing.data as Claim
      }
      const [count] =
        await sql`select count(*)::int as total from private.reward_claims where campaign_id = ${campaign.id}`
      if (count.total >= locked.data.maxClaims)
        throw new ApiError(409, 'CAMPAIGN_FULL', 'All rewards have been reserved.')
      const claim: Claim = {
        id: randomUUID(),
        campaignId: campaign.id,
        sgtMint,
        wallet,
        amount: locked.data.amount,
        state: 'reserved',
        signature: null,
        signedTransaction: null,
        lastValidBlockHeight: null,
        createdAt: new Date().toISOString(),
      }
      await sql`insert into private.reward_claims (id, campaign_id, sgt_mint, wallet, data) values (${claim.id}, ${claim.campaignId}, ${sgtMint}, ${wallet}, ${sql.json(claim as unknown as postgres.JSONValue)})`
      return claim
    }) as Promise<Claim>
  }
  async getClaim(id: string): Promise<Claim | null> {
    const [row] = await this.sql`select data from private.reward_claims where id = ${id}`
    return row?.data ?? null
  }
  async getFaucetBudget(campaignId: string): Promise<FaucetBudget | null> {
    const [row] = await this
      .sql`select baseline_supply::text, allocated_units::text, max_supply::text from private.faucet_budgets where campaign_id = ${campaignId}`
    return row
      ? {
          baselineSupply: row.baseline_supply,
          allocatedUnits: row.allocated_units,
          maxSupply: row.max_supply,
        }
      : null
  }
  async registerFaucetBudget(campaign: Campaign, baselineSupply: string) {
    await this.sql.begin(async (sql) => {
      await sql`select id from private.campaigns where id = ${campaign.id} for update`
      const [existing] =
        await sql`select max_supply::text from private.faucet_budgets where campaign_id = ${campaign.id}`
      if (existing) {
        if (existing.max_supply !== campaign.maxSupply)
          throw new Error('Faucet supply ceiling cannot change.')
        return
      }
      await sql`insert into private.faucet_budgets (campaign_id, baseline_supply, allocated_units, max_supply)
        select ${campaign.id}, ${baselineSupply}::numeric,
          coalesce(sum((data->>'amount')::numeric), 0), ${campaign.maxSupply!}::numeric
        from private.reward_claims where campaign_id = ${campaign.id} and data->>'state' <> 'finalized'
          and not (data->>'state' = 'failed' and coalesce((data->>'attemptCount')::int, 0) >= 3)
        on conflict (campaign_id) do nothing`
    })
  }
  async getFaucetState(campaignId: string, wallet?: string): Promise<FaucetState> {
    const [window] = await this.sql`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD') as day`
    const [row] = await this.sql`select
      (select count(*)::int from private.reward_claims where campaign_id = ${campaignId} and claim_day = ${window.day}::date) as today,
      (select data from private.reward_claims where campaign_id = ${campaignId} and wallet = ${wallet ?? ''} and
        (claim_day = ${window.day}::date or (data->>'state' <> 'finalized' and not (data->>'state' = 'failed' and coalesce((data->>'attemptCount')::int, 0) >= 3))) order by created_at limit 1) as claim,
      baseline_supply::text, allocated_units::text, max_supply::text
      from private.faucet_budgets where campaign_id = ${campaignId}`
    if (!row) throw new Error('Daily faucet budget is not initialized.')
    return {
      day: window.day,
      resetAt: new Date(Date.parse(`${window.day}T00:00:00.000Z`) + 86400000).toISOString(),
      claimsToday: row.today,
      budget: {
        baselineSupply: row.baseline_supply,
        allocatedUnits: row.allocated_units,
        maxSupply: row.max_supply,
      },
      claim: row.claim ?? null,
    }
  }
  async reserveFaucetClaim(campaignId: string, wallet: string): Promise<Claim> {
    try {
      const [row] = await this
        .sql`select private.reserve_daily_faucet(${campaignId}, ${wallet}, ${randomUUID()}::uuid) as claim`
      return row.claim
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      if (code === 'FAUCET_DAILY_CAP')
        throw new ApiError(409, code, 'Today’s faucet allocations have all been reserved.')
      if (code === 'FAUCET_SUPPLY_CAP')
        throw new ApiError(503, code, 'The mock mint supply ceiling has been reached.')
      if (code === 'FAUCET_DISABLED') throw new ApiError(503, code, 'The daily faucet is disabled.')
      throw error
    }
  }
  async listPendingClaims(
    campaignId: string,
    afterId = '00000000-0000-0000-0000-000000000000',
  ): Promise<Claim[]> {
    return (
      await this
        .sql`select data from private.reward_claims where campaign_id = ${campaignId} and id > ${afterId}::uuid
      and data->>'state' not in ('finalized', 'expired') and not (data->>'state' = 'failed' and coalesce((data->>'attemptCount')::int, 0) >= 3)
      order by id limit 100`
    ).map((row) => row.data)
  }
  async ingest(events: IndexedEvent[], checkpoint: { source: string; signature: string; slot: number }) {
    await this.sql.begin(async (sql) => {
      for (const event of events)
        await sql`insert into private.indexed_events
          (signature, instruction_path, slot, wallet, post_id, finality, observed_at, sgt_mint, data)
          values (${event.signature}, ${event.instructionPath}, ${event.slot}, ${event.wallet},
            ${event.postId}, ${event.finality}, ${event.observedAt ?? null}, ${event.sgtMint ?? null},
            ${sql.json(event as unknown as postgres.JSONValue)})
          on conflict (signature, instruction_path) do update set
            finality = excluded.finality, observed_at = excluded.observed_at,
            sgt_mint = excluded.sgt_mint, data = excluded.data
          where indexed_events.finality <> 'finalized'`
      await sql`insert into private.indexer_checkpoints (source, signature, slot) values (${checkpoint.source}, ${checkpoint.signature}, ${checkpoint.slot}) on conflict (source) do update set signature = excluded.signature, slot = excluded.slot where indexer_checkpoints.slot <= excluded.slot`
    })
  }
  async reconcile(signature: string, status: 'finalized' | 'dropped') {
    if (status === 'dropped')
      await this
        .sql`delete from private.indexed_events where signature = ${signature} and finality <> 'finalized'`
    else
      await this
        .sql`update private.indexed_events set finality = 'finalized', data = data || '{"finality":"finalized"}'::jsonb where signature = ${signature}`
  }
  async getEvents(wallet: string): Promise<IndexedEvent[]> {
    return (
      await this
        .sql`select data from private.indexed_events where wallet = ${wallet} order by slot desc limit 1000`
    ).map((row) => row.data)
  }
  async getPositionHistory(wallet: string): Promise<PositionHistory[]> {
    const rows = await this.sql`select post_id,
      coalesce(sum((data->>'baseAmount')::numeric) filter (where data->>'kind' = 'buy'), 0)::text bought_base,
      coalesce(sum((data->>'baseAmount')::numeric) filter (where data->>'kind' = 'sell'), 0)::text sold_base,
      coalesce(sum((data->>'quoteAmount')::numeric) filter (where data->>'kind' = 'buy'), 0)::text bought_quote,
      coalesce(sum((data->>'quoteAmount')::numeric) filter (where data->>'kind' = 'sell'), 0)::text sold_quote
      from private.indexed_events where wallet = ${wallet} and finality in ('confirmed', 'finalized') group by post_id`
    return rows.map((row) => ({
      postId: row.post_id,
      boughtBaseAmount: row.bought_base,
      soldBaseAmount: row.sold_base,
      boughtQuoteAmount: row.bought_quote,
      soldQuoteAmount: row.sold_quote,
    }))
  }
  async getPostEvents(postId: string): Promise<IndexedEvent[]> {
    return (
      await this
        .sql`select data from private.indexed_events where post_id = ${postId} order by slot desc, signature collate "C" desc, instruction_path collate "C" desc limit 100`
    ).map((row) => row.data)
  }
  async listPredictionEvents(postId: string, startsAt: string, endsAt: string): Promise<IndexedEvent[]> {
    return (
      await this.sql`select data from private.indexed_events
        where post_id = ${postId} and finality in ('confirmed', 'finalized')
          and ((observed_at >= ${startsAt}::timestamptz and observed_at < ${endsAt}::timestamptz)
            or observed_at is null)
        order by slot, signature collate "C", instruction_path collate "C"`
    ).map((row) => row.data)
  }
  async putIntent(intent: TransactionIntent) {
    await this
      .sql`insert into private.transaction_intents (id, wallet, post_id, state, data) values (${intent.id}, ${intent.wallet}, ${intent.postId || null}, ${intent.state}, ${this.sql.json(intent as unknown as postgres.JSONValue)}) on conflict do nothing`
  }
  async getIntent(id: string): Promise<TransactionIntent | null> {
    const [row] = await this.sql`select data from private.transaction_intents where id = ${id}`
    return row?.data ?? null
  }
  async getActiveLaunch(postId: string): Promise<TransactionIntent | null> {
    const [row] = await this
      .sql`select data from private.transaction_intents where post_id = ${postId} and data->>'kind' = 'launch' and state not in ('failed', 'expired') limit 1`
    return row?.data ?? null
  }
  async getActivePredictionIntent(postId: string, sgtMint: string): Promise<TransactionIntent | null> {
    const [row] = await this.sql`select data from private.transaction_intents
      where post_id = ${postId} and data->>'kind' = 'prediction-stake'
        and data #>> '{envelope,sgtMint}' = ${sgtMint}
        and state in ('prepared', 'pending', 'confirmed') limit 1`
    return row?.data ?? null
  }
  async listPredictionStakeIntents(
    postId: string,
    marketId: string,
    afterId: string,
    limit: number,
  ): Promise<TransactionIntent[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
      throw new Error('Prediction intent page size is invalid.')
    return (
      await this.sql`select data from private.transaction_intents
        where post_id = ${postId} and data->>'kind' = 'prediction-stake'
          and data #>> '{envelope,marketId}' = ${marketId}
          and id > ${afterId}::uuid
        order by id limit ${limit}`
    ).map((row) => row.data)
  }
  async hasUnsettledPredictionTrades(postId: string, createdBefore: string) {
    const [row] = await this.sql`select exists(
      select 1 from private.transaction_intents
      where post_id = ${postId}
        and data->>'kind' = 'trade'
        and state in ('prepared', 'pending', 'confirmed')
        and created_at < ${createdBefore}::timestamptz
    ) waiting`
    return row.waiting
  }
  async listUnsettledIntents(): Promise<TransactionIntent[]> {
    return (
      await this
        .sql`select data from private.transaction_intents where state in ('prepared', 'pending', 'confirmed') order by created_at limit 100`
    ).map((row) => row.data)
  }
  async updateIntent(id: string, state: TransactionIntent['state'], signature: string | null) {
    const rows = await this
      .sql`update private.transaction_intents set state = ${state}, signature = ${signature}, data = data || ${this.sql.json({ state, signature })} where id = ${id} and state <> 'finalized' and (signature is null or signature = ${signature}) returning id`
    return rows.length === 1
  }
  async registerIntentSignature(id: string, wallet: string, signature: string) {
    return this.sql.begin(async (sql) => {
      const [intent] = await sql`select state, signature, data from private.transaction_intents
        where id = ${id} and wallet = ${wallet} for update`
      if (!intent || (intent.signature && intent.signature !== signature)) return null
      if (intent.state === 'expired' || intent.state === 'failed') return null
      if (!intent.signature) {
        const patch = { state: 'pending', signature }
        const [updated] = await sql`update private.transaction_intents
          set state = 'pending', signature = ${signature}, data = data || ${sql.json(patch)}
          where id = ${id} and state = 'prepared' and signature is null returning data`
        return (updated?.data ?? null) as TransactionIntent | null
      }
      return intent.data as TransactionIntent
    }) as Promise<TransactionIntent | null>
  }
  async attachMarket(postId: string, market: NonNullable<Post['market']>) {
    await this
      .sql`update public.posts set data = data || ${this.sql.json({ market })} where id = ${postId} and data->>'market' is null`
  }
  async listSocialActions(postId: string, endsAt: string): Promise<SocialAction[]> {
    return (
      await this.sql`select data || jsonb_build_object('sequence', sequence::text) as data
        from private.social_actions where post_id = ${postId}
        and created_at < ${endsAt}::timestamptz order by created_at, sequence`
    ).map((row) => row.data)
  }
  async putPredictionMarket(market: PredictionMarket) {
    const rows = await this.sql`insert into private.prediction_markets
      (id, post_id, onchain_market_id, onchain_address, post_hash, rules_hash, quote_decimals,
        creator_sgt_mint, creator_identity_hash, phase,
        prediction_closes_at, observation_ends_at, data)
      values (${market.id}, ${market.postId}, ${market.onchainMarketId}, ${market.onchainAddress},
        ${market.postHash}, ${market.rulesHash}, ${market.quoteDecimals},
        ${market.creatorSgtMint}, ${market.creatorIdentityHash},
        ${market.phase}, ${market.predictionClosesAt},
        ${market.observationEndsAt}, ${this.sql.json(market as unknown as postgres.JSONValue)})
      on conflict (id) do update set phase = excluded.phase,
        prediction_closes_at = excluded.prediction_closes_at,
        observation_ends_at = excluded.observation_ends_at, data = excluded.data, updated_at = now()
      where prediction_markets.post_id = excluded.post_id
        and prediction_markets.onchain_market_id = excluded.onchain_market_id
        and prediction_markets.onchain_address = excluded.onchain_address
        and prediction_markets.post_hash = excluded.post_hash
        and prediction_markets.rules_hash = excluded.rules_hash
        and prediction_markets.quote_decimals = excluded.quote_decimals
        and prediction_markets.creator_sgt_mint is not distinct from excluded.creator_sgt_mint
        and prediction_markets.creator_identity_hash is not distinct from excluded.creator_identity_hash
        and prediction_markets.data->>'creatorWallet' = excluded.data->>'creatorWallet'
        and prediction_markets.data->>'metric' = excluded.data->>'metric'
        and prediction_markets.data->>'target' = excluded.data->>'target'
        and prediction_markets.data->>'backingThreshold' = excluded.data->>'backingThreshold'
        and prediction_markets.data->>'predictionClosesAt' = excluded.data->>'predictionClosesAt'
        and prediction_markets.data->>'observationStartsAt' = excluded.data->>'observationStartsAt'
        and prediction_markets.data->>'observationEndsAt' = excluded.data->>'observationEndsAt'
        and prediction_markets.data->>'minParticipantsPerSide' = excluded.data->>'minParticipantsPerSide'
        and prediction_markets.data->>'minStake' = excluded.data->>'minStake'
        and prediction_markets.data->>'maxStake' = excluded.data->>'maxStake'
        and prediction_markets.data->>'quoteDecimals' = excluded.data->>'quoteDecimals'
        and prediction_markets.data->>'policyVersion' = excluded.data->>'policyVersion'
        and prediction_markets.data->>'queryVersion' = excluded.data->>'queryVersion'
      returning id`
    if (rows.length !== 1) throw new Error('Prediction market identity cannot change.')
  }
  async getPredictionMarket(id: string): Promise<PredictionMarket | null> {
    const [row] = await this.sql`select data from private.prediction_markets where id = ${id}`
    return row?.data ?? null
  }
  async getPredictionMarketForPost(postId: string): Promise<PredictionMarket | null> {
    const [row] = await this.sql`select data from private.prediction_markets where post_id = ${postId}
      and data->'postRemoved' is distinct from 'true'::jsonb
      order by prediction_closes_at desc, created_at desc limit 1`
    return row?.data ?? null
  }
  async listPredictionMarkets(): Promise<PredictionMarket[]> {
    return (await this.sql`select data from private.prediction_markets order by created_at desc`).map(
      (row) => row.data,
    )
  }
  async listPredictionMarketsForPosts(postIds: string[]): Promise<PredictionMarket[]> {
    if (!postIds.length) return []
    return (
      await this.sql`select distinct on (post_id) data from private.prediction_markets
        where post_id = any(${postIds}::text[])
        and data->'postRemoved' is distinct from 'true'::jsonb
        order by post_id, prediction_closes_at desc, created_at desc`
    ).map((row) => row.data)
  }
  async listDuePredictionMarkets(now: string): Promise<PredictionMarket[]> {
    return (
      await this.sql`select data from private.prediction_markets where
        (phase = 'open' and prediction_closes_at <= ${now}::timestamptz)
        or (phase = 'observing' and (data->>'finalityGraceEndsAt')::timestamptz <= ${now}::timestamptz)
        or (phase = 'proposed' and (data->>'challengeEndsAt')::timestamptz <= ${now}::timestamptz)
        order by observation_ends_at limit 100`
    ).map((row) => row.data)
  }
  async putPredictionPosition(position: PredictionPosition) {
    const rows = await this.sql`insert into private.prediction_positions
      (market_id, sgt_mint, wallet, side, data)
      values (${position.marketId}, ${position.sgtMint}, ${position.wallet}, ${position.side},
        ${this.sql.json(position as unknown as postgres.JSONValue)})
      on conflict (market_id, sgt_mint) do update set data = excluded.data, updated_at = now()
      where prediction_positions.wallet = excluded.wallet and prediction_positions.side = excluded.side
      returning market_id`
    if (rows.length !== 1) throw new Error('Prediction position identity and side cannot change.')
  }
  async getPredictionPosition(id: string, wallet: string): Promise<PredictionPosition | null> {
    const [row] = await this.sql`select data from private.prediction_positions
      where market_id = ${id} and wallet = ${wallet}`
    return row?.data ?? null
  }
  async getPredictionPositionForIdentity(id: string, sgtMint: string): Promise<PredictionPosition | null> {
    const [row] = await this.sql`select data from private.prediction_positions
      where market_id = ${id} and sgt_mint = ${sgtMint}`
    return row?.data ?? null
  }
  async listPredictionPositions(id: string): Promise<PredictionPosition[]> {
    return (await this.sql`select data from private.prediction_positions where market_id = ${id}`).map(
      (row) => row.data,
    )
  }
  async listWalletPredictionPositions(wallet: string): Promise<PredictionPosition[]> {
    return (
      await this.sql`select data from private.prediction_positions where wallet = ${wallet}
        order by updated_at desc`
    ).map((row) => row.data)
  }
  async putPredictionEvidence(evidence: PredictionEvidence) {
    const rows = await this.sql`insert into private.prediction_evidence
      (market_id, evidence_hash, canonical_json, data)
      values (${evidence.marketId}, ${evidence.evidenceHash}, ${evidence.canonicalJson},
        ${this.sql.json(evidence as unknown as postgres.JSONValue)})
      on conflict (market_id) do update set data = prediction_evidence.data
      where prediction_evidence.evidence_hash = excluded.evidence_hash returning market_id`
    if (rows.length !== 1) throw new Error('Prediction evidence is immutable.')
  }
  async getPredictionEvidence(id: string): Promise<PredictionEvidence | null> {
    const [row] = await this.sql`select data from private.prediction_evidence where market_id = ${id}`
    return row?.data ?? null
  }
  async putQuote(id: string, value: Record<string, unknown>) {
    await this
      .sql`insert into private.trade_quotes (id, data, expires_at) values (${id}, ${this.sql.json(value as postgres.JSONValue)}, ${String(value.expiresAt)}) on conflict (id) do nothing`
  }
  async getQuote(id: string): Promise<Record<string, unknown> | null> {
    const [row] = await this
      .sql`select data from private.trade_quotes where id = ${id} and expires_at > now()`
    return row?.data ?? null
  }
  async close() {
    await this.sql.end()
  }
}
