import assert from 'node:assert/strict'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { PostgresRepository } from '../src/postgres.js'
import { MemoryRepository } from '../src/memory.js'
import { positionPerformance } from '../src/portfolio.js'
import type { IndexedEvent } from '../src/domain.js'

function repositoryFor(db: PGlite) {
  const sql: any = Object.assign(
    async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const query = parts.reduce((text, part, index) => text + (index ? `$${index}` : '') + part, '')
      return (await db.query(query, values)).rows
    },
    { json: (value: unknown) => JSON.stringify(value) },
  )
  sql.begin = async <T>(fn: (client: typeof sql) => Promise<T>) => {
    await db.exec('begin')
    try {
      const result = await fn(sql)
      await db.exec('commit')
      return result
    } catch (error) {
      await db.exec('rollback')
      throw error
    }
  }
  const repository = Object.create(PostgresRepository.prototype) as PostgresRepository
  Object.defineProperty(repository, 'sql', { value: sql })
  return repository
}

test('full SQL position totals retain old closed trades beyond the recent-event limit', async () => {
  const db = new PGlite()
  const repository = repositoryFor(db)
  const memory = new MemoryRepository(false)
  try {
    await db.exec(`create schema private;
      create table private.indexed_events(signature text, instruction_path text, slot bigint, wallet text, post_id text, finality text, data jsonb);`)
    const event = (
      signature: string,
      slot: number,
      kind: 'buy' | 'sell',
      baseAmount: string,
      quoteAmount: string,
    ): IndexedEvent => ({
      signature,
      slot,
      kind,
      baseAmount,
      quoteAmount,
      instructionPath: 'verified-intent',
      wallet: 'owner',
      postId: 'post',
      finality: 'finalized',
    })
    const trades = [
      event('old-buy', 1, 'buy', '9007199254740993', '100'),
      event('old-sell', 2, 'sell', '9007199254740993', '120'),
      event('recent-buy', 1003, 'buy', '10', '10'),
    ]
    for (const trade of trades)
      await db.query('insert into private.indexed_events values($1,$2,$3,$4,$5,$6,$7)', [
        trade.signature,
        trade.instructionPath,
        trade.slot,
        trade.wallet,
        trade.postId,
        trade.finality,
        trade,
      ])
    await db.exec(`insert into private.indexed_events
      select 'filler-'||n,'verified-intent',n,'owner','other-post','finalized',
      jsonb_build_object('kind','buy','baseAmount','1','quoteAmount','1','postId','other-post')
      from generate_series(3,1002) n;
      insert into private.indexed_events values('unrelated','verified-intent',1004,'another-owner','post','finalized',
      '{"kind":"buy","baseAmount":"99999","quoteAmount":"99999"}');`)
    const recent = await repository.getEvents('owner')
    assert.equal(recent.length, 1000)
    assert.equal(recent.filter((item) => item.postId === 'post').length, 1)
    const total = (await repository.getPositionHistory('owner')).find((item) => item.postId === 'post')!
    assert.deepEqual(total, {
      postId: 'post',
      boughtBaseAmount: '9007199254741003',
      soldBaseAmount: '9007199254740993',
      boughtQuoteAmount: '110',
      soldQuoteAmount: '120',
    })
    assert.equal(positionPerformance('10', '20', total).profitLossQuoteAmount, '30')
    await memory.ingest(trades, { source: 'test', signature: 'recent-buy', slot: 1003 })
    assert.deepEqual(await memory.getPositionHistory('owner'), [total])
    assert.deepEqual(await repository.getPositionHistory('no-events'), [])
  } finally {
    await db.close()
  }
})

test('SQL intent signature CAS has one winner and never changes a finalized signature', async () => {
  const db = new PGlite()
  const repository = repositoryFor(db)
  try {
    await db.exec(`create schema private;
      create table private.transaction_intents(id text primary key, state text not null, signature text unique, data jsonb not null);
      insert into private.transaction_intents values('intent','prepared',null,'{"id":"intent","state":"prepared","signature":null}');`)
    const updates = await Promise.all([
      repository.updateIntent('intent', 'confirmed', 'signature-a'),
      repository.updateIntent('intent', 'confirmed', 'signature-b'),
    ])
    assert.equal(updates.filter(Boolean).length, 1)
    const stored = (await repository.getIntent('intent'))!
    const winner = stored.signature!
    const loser = winner === 'signature-a' ? 'signature-b' : 'signature-a'
    assert.equal(await repository.updateIntent('intent', 'finalized', winner), true)
    assert.equal(await repository.updateIntent('intent', 'confirmed', loser), false)
    assert.equal(await repository.updateIntent('intent', 'pending', winner), false)
    assert.equal((await repository.getIntent('intent'))?.signature, winner)
    assert.equal((await repository.getIntent('intent'))?.state, 'finalized')
    assert.equal(await repository.updateIntent('absent', 'confirmed', winner), false)
  } finally {
    await db.close()
  }
})

test('SQL SGT policy is durable across wallet rebinding', async () => {
  const db = new PGlite()
  const repository = repositoryFor(db)
  try {
    await db.exec(`create schema private;
      create table private.seeker_identity_records(
        sgt_mint text primary key, first_verified_at timestamptz not null,
        moderation_blocked boolean not null, data jsonb not null);
      create table private.seeker_identities(
        sgt_mint text primary key, wallet text not null unique, verified_at timestamptz not null,
        last_checked_at timestamptz not null, data jsonb not null);
      create table private.seeker_identity_checks(
        wallet text, sgt_mint text, verified boolean, checked_at timestamptz, data jsonb);
      create table public.profiles(wallet text primary key, data jsonb not null);
      insert into public.profiles values ('old','{"seekerVerified":true}'), ('new','{"seekerVerified":true}');`)
    const first = await repository.bindSeekerIdentity({
      wallet: 'old',
      sgtMint: 'durable-mint',
      verifiedAt: '2029-01-01T00:00:00.000Z',
      lastCheckedAt: '2029-01-01T00:00:00.000Z',
      moderationBlocked: true,
    })
    assert.equal(first.moderationBlocked, true)
    await repository.clearSeekerIdentity('old', '2029-01-02T00:00:00.000Z')
    const rebound = await repository.bindSeekerIdentity({
      wallet: 'new',
      sgtMint: 'durable-mint',
      verifiedAt: '2029-01-03T00:00:00.000Z',
      lastCheckedAt: '2029-01-03T00:00:00.000Z',
      moderationBlocked: false,
    })
    assert.equal(rebound.verifiedAt, '2029-01-01T00:00:00.000Z')
    assert.equal(rebound.moderationBlocked, true)
    assert.equal((await repository.getSeekerIdentity('new'))?.moderationBlocked, true)
  } finally {
    await db.close()
  }
})

test('SQL prediction event coverage retains finalized rows without block time', async () => {
  const db = new PGlite()
  const repository = repositoryFor(db)
  try {
    await db.exec(`create schema private;
      create table private.indexed_events(
        signature text, instruction_path text, slot bigint, post_id text, finality text,
        observed_at timestamptz, data jsonb);
      insert into private.indexed_events values
        ('missing-time','0',1,'post','finalized',null,
          '{"signature":"missing-time","instructionPath":"0","slot":1,"postId":"post","finality":"finalized","observedAt":null}'),
        ('outside','0',2,'post','finalized','2028-01-01T00:00:00Z',
          '{"signature":"outside","instructionPath":"0","slot":2,"postId":"post","finality":"finalized","observedAt":"2028-01-01T00:00:00.000Z"}');`)
    const events = await repository.listPredictionEvents(
      'post',
      '2030-01-01T00:00:00.000Z',
      '2030-01-02T00:00:00.000Z',
    )
    assert.deepEqual(
      events.map((event) => event.signature),
      ['missing-time'],
    )
  } finally {
    await db.close()
  }
})

test('SQL prediction intent recovery keyset-paginates every matching immutable build', async () => {
  const db = new PGlite()
  const repository = repositoryFor(db)
  try {
    await db.exec(`create schema private;
      create table private.transaction_intents(
        id uuid primary key, post_id text, created_at timestamptz not null default now(),
        data jsonb not null
      );
      insert into private.transaction_intents(id, post_id, data)
      select ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'post', jsonb_build_object(
        'id', '00000000-0000-0000-0000-' || lpad(n::text, 12, '0'),
        'kind', 'prediction-stake',
        'postId', 'post',
        'envelope', jsonb_build_object('marketId', 'market')
      ) from generate_series(1, 502) n;
      insert into private.transaction_intents values
        ('10000000-0000-0000-0000-000000000001', 'post', now(),
          '{"id":"10000000-0000-0000-0000-000000000001","kind":"prediction-stake","postId":"post","envelope":{"marketId":"other"}}'),
        ('10000000-0000-0000-0000-000000000002', 'elsewhere', now(),
          '{"id":"10000000-0000-0000-0000-000000000002","kind":"prediction-stake","postId":"elsewhere","envelope":{"marketId":"market"}}'),
        ('10000000-0000-0000-0000-000000000003', 'post', now(),
          '{"id":"10000000-0000-0000-0000-000000000003","kind":"trade","postId":"post","envelope":{"marketId":"market"}}');`)
    const first = await repository.listPredictionStakeIntents(
      'post',
      'market',
      '00000000-0000-0000-0000-000000000000',
      500,
    )
    assert.equal(first.length, 500)
    assert.equal(first[0].id, '00000000-0000-0000-0000-000000000001')
    assert.equal(first.at(-1)?.id, '00000000-0000-0000-0000-000000000500')
    const second = await repository.listPredictionStakeIntents('post', 'market', first.at(-1)!.id, 500)
    assert.deepEqual(
      second.map((intent) => intent.id),
      ['00000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-000000000502'],
    )
    assert.deepEqual(
      await repository.listPredictionStakeIntents('post', 'market', second.at(-1)!.id, 500),
      [],
    )
  } finally {
    await db.close()
  }
})

test('SQL prediction settlement waits only for pre-cutoff unsettled post trades', async () => {
  const db = new PGlite()
  const repository = repositoryFor(db)
  try {
    await db.exec(`create schema private;
      create table private.transaction_intents(
        id uuid primary key, post_id text, state text not null,
        created_at timestamptz not null, data jsonb not null
      );
      insert into private.transaction_intents values
        ('00000000-0000-0000-0000-000000000001', 'post', 'prepared', '2030-01-01T12:00:00Z',
          '{"kind":"trade"}'),
        ('00000000-0000-0000-0000-000000000002', 'post', 'pending', '2030-01-03T00:00:00Z',
          '{"kind":"trade"}'),
        ('00000000-0000-0000-0000-000000000003', 'post', 'failed', '2030-01-01T12:00:00Z',
          '{"kind":"trade"}'),
        ('00000000-0000-0000-0000-000000000004', 'other', 'pending', '2030-01-01T12:00:00Z',
          '{"kind":"trade"}'),
        ('00000000-0000-0000-0000-000000000005', 'post', 'pending', '2030-01-01T12:00:00Z',
          '{"kind":"prediction-stake"}');`)
    assert.equal(await repository.hasUnsettledPredictionTrades('post', '2030-01-02T00:00:00.000Z'), true)
    await db.exec(`update private.transaction_intents set state='expired'
      where id='00000000-0000-0000-0000-000000000001';`)
    assert.equal(await repository.hasUnsettledPredictionTrades('post', '2030-01-02T00:00:00.000Z'), false)
  } finally {
    await db.close()
  }
})

test('pre-broadcast signature registration is owner scoped, idempotent and cannot replace a signature', async () => {
  const db = new PGlite()
  const repository = repositoryFor(db)
  try {
    await db.exec(`create schema private;
      create table private.transaction_intents(
        id text primary key, wallet text not null, state text not null,
        signature text unique, data jsonb not null
      );
      insert into private.transaction_intents values(
        'intent','owner','prepared',null,
        '{"id":"intent","wallet":"owner","state":"prepared","signature":null}'
      );`)
    const first = await repository.registerIntentSignature('intent', 'owner', 'signature-a')
    assert.equal(first?.state, 'pending')
    assert.equal(first?.signature, 'signature-a')
    assert.equal(
      (await repository.registerIntentSignature('intent', 'owner', 'signature-a'))?.signature,
      'signature-a',
    )
    assert.equal(await repository.registerIntentSignature('intent', 'owner', 'signature-b'), null)
    assert.equal(await repository.registerIntentSignature('intent', 'attacker', 'signature-a'), null)
    await repository.updateIntent('intent', 'finalized', 'signature-a')
    assert.equal(
      (await repository.registerIntentSignature('intent', 'owner', 'signature-a'))?.state,
      'finalized',
    )
  } finally {
    await db.close()
  }
})
