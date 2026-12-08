import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

test('prediction migration enforces unique markets, identity snapshots and append-only evidence sources', async () => {
  const db = new PGlite()
  try {
    await db.exec('create role anon; create role authenticated;')
    for (const file of ['20261013000133_clout_initial.sql', '20261207000000_prediction_markets.sql'])
      await db.exec(await readFile(new URL(`../../../supabase/migrations/${file}`, import.meta.url), 'utf8'))
    for (const wallet of ['creator', 'actor'])
      await db.query('insert into public.profiles(wallet,data) values($1,$2)', [
        wallet,
        { wallet, seekerVerified: true },
      ])
    const post = (id: string, baseMint: string, dbcPool: string) => ({
      id,
      creatorWallet: 'creator',
      status: 'ready',
      market: { baseMint, dbcPool },
    })
    await db.query('insert into public.posts(id,creator_wallet,status,data) values($1,$2,$3,$4)', [
      'one',
      'creator',
      'ready',
      post('one', 'mint', 'pool'),
    ])
    await assert.rejects(
      db.query('insert into public.posts(id,creator_wallet,status,data) values($1,$2,$3,$4)', [
        'two',
        'creator',
        'ready',
        post('two', 'mint', 'other-pool'),
      ]),
      /unique constraint/,
    )
    const action = {
      sequence: '0',
      id: '00000000-0000-4000-8000-000000000001',
      postId: 'one',
      wallet: 'actor',
      sgtMint: 'sgt',
      kind: 'like',
      sourceId: null,
      bodyLength: null,
      policyVersion: 1,
      verification: 'verified',
      createdAt: '2030-01-01T00:00:00Z',
    }
    await db.query(
      `insert into private.social_actions
      (id,post_id,wallet,sgt_mint,kind,source_id,body_length,policy_version,verification_status,created_at,data)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        action.id,
        action.postId,
        action.wallet,
        action.sgtMint,
        action.kind,
        action.sourceId,
        action.bodyLength,
        action.policyVersion,
        action.verification,
        action.createdAt,
        action,
      ],
    )
    await assert.rejects(
      db.query('delete from private.social_actions where id=$1', [action.id]),
      /append-only/,
    )
    await db.exec('set role anon;')
    await assert.rejects(db.query('select * from private.prediction_markets'), /permission denied/)
  } finally {
    await db.close()
  }
})
