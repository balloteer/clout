import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  filterFeedPosts,
  interleaveMarkets,
  mergePreviewFeed,
  orderFeedPosts,
  provenFeedPostIds,
} from './catalog'
import curatedContent from './curated-content.json'
import archivedContent from '../../../../packages/shared/src/archived-curated-content.json'
import retiredContent from '../../../../packages/shared/src/retired-curated-content.json'
import { sampleContent } from '../../../../packages/shared/src/sample-content'
import { sampleMarkets } from '../../../../packages/shared/src/sample-markets'

test('featured videos have reviewed portrait dimensions and original attribution', () => {
  assert.ok(curatedContent.length >= 8)
  for (const post of curatedContent) {
    assert.ok(post.width > 0 && post.height >= 720, post.id)
    assert.ok(post.width / post.height <= 0.65, `${post.id} must be a native portrait source`)
    assert.ok(post.durationSeconds > 0 && post.durationSeconds <= 90, post.id)
    if (post.id.startsWith('x-'))
      assert.equal(post.source.url, `https://x.com/${post.source.handle}/status/${post.id.slice(2)}`)
    else assert.ok(post.source.url.startsWith('https://www.youtube.com/shorts/'))
  }
})

test('API refresh preserves curated videos and bundled samples alongside community posts', () => {
  const preview = [
    { id: 'x-1', market: false },
    { id: 'sample-001', market: false },
  ]
  assert.deepEqual(mergePreviewFeed(preview, []), preview)
  assert.deepEqual(
    mergePreviewFeed(preview, [
      { id: 'sample-001', market: true },
      { id: 'community-1', market: false },
      { id: 'community-1', market: false },
    ]),
    [
      { id: 'sample-001', market: true },
      { id: 'x-1', market: false },
      { id: 'community-1', market: false },
    ],
  )
})

test('the active portrait catalog retains its markets and order after API refresh', () => {
  const preview = [
    ...curatedContent.map((post) => ({
      id: post.id,
      creator: post.creator,
      market: !!sampleMarkets[post.id],
    })),
    ...sampleContent.map((post) => ({
      id: post.id,
      creator: post.creator,
      market: !!sampleMarkets[post.id],
    })),
  ]
  const initial = interleaveMarkets(preview)
  const refreshed = mergePreviewFeed(initial, [...preview].reverse())
  const expectedCount = sampleContent.length + curatedContent.length
  assert.ok(expectedCount >= 50)
  assert.equal(initial.length, expectedCount)
  assert.equal(initial[0].market, true)
  assert.ok(sampleMarkets[initial[0].id])
  assert.deepEqual(refreshed, initial, 'API hydration preserves catalog order without duplicate posts')
  assert.equal(new Set(refreshed.map((post) => post.id)).size, expectedCount)
  const markets = filterFeedPosts(refreshed, 'markets', [])
  assert.equal(markets.length, preview.filter((post) => post.market).length)
  assert.ok(markets.every((post) => post.market && sampleMarkets[post.id]))
  assert.deepEqual(filterFeedPosts(refreshed, 'for-you', []), refreshed)
  assert.deepEqual(
    filterFeedPosts(refreshed, 'following', [curatedContent[0].creator]),
    refreshed.filter((post) => post.creator === curatedContent[0].creator),
  )
})

test('active and retired catalog posts retain distinct registered markets and launch receipts', () => {
  const ids = [
    ...new Set(
      [...curatedContent, ...retiredContent, ...archivedContent, ...sampleContent].map((post) => post.id),
    ),
  ]
  assert.ok(ids.length >= 68, 'all original market registrations remain available')
  assert.ok(Object.keys(sampleMarkets).length >= 68)
  assert.ok(Object.keys(sampleMarkets).every((id) => ids.includes(id)))
  const registrations = Object.keys(sampleMarkets).map((id) => {
    const market = sampleMarkets[id]
    assert.ok(market, `Missing verified market for ${id}`)
    assert.equal(market.postId, id)
    assert.ok(market.creatorWallet)
    assert.ok(market.baseMint)
    assert.ok(market.dbcPool)
    assert.ok(market.signature)
    return market
  })
  for (const field of ['baseMint', 'dbcPool', 'signature'] as const)
    assert.equal(new Set(registrations.map((market) => market[field])).size, registrations.length, field)
})

test('market availability updates remove unavailable posts from the Markets filter', () => {
  const refreshed = mergePreviewFeed(
    [{ id: 'market', creator: 'creator', market: true }],
    [{ id: 'market', creator: 'creator', market: false }],
  )
  assert.deepEqual(filterFeedPosts(refreshed, 'markets', []), [])
  assert.equal(refreshed.length, 1, 'the video remains available in For you')
})

test('prediction posts remain discoverable in the Markets filter without a legacy backing market', () => {
  const posts = [
    { id: 'prediction', creator: 'caller', market: false },
    { id: 'legacy', creator: 'backer', market: true },
    { id: 'video', creator: 'viewer', market: false },
  ]
  assert.deepEqual(filterFeedPosts(posts, 'markets', [], ['prediction']), posts.slice(0, 2))
})

test('feed order is session-stable, immutable and changes on an intentional refresh', () => {
  const posts = Array.from({ length: 12 }, (_, index) => ({
    id: `post-${index}`,
    creator: `creator-${index % 3}`,
    market: index % 2 === 0,
  }))
  const original = posts.map((post) => post.id)
  const preferredPostIds = ['post-1', 'post-3', 'post-5', 'post-7']
  const options = { predictionPostIds: ['post-9'], preferredPostIds }
  const first = orderFeedPosts(posts, { seed: 'session:0', ...options })
  const again = orderFeedPosts(posts, { seed: 'session:0', ...options })
  const refreshed = orderFeedPosts(posts, { seed: 'session:1', ...options })

  assert.deepEqual(again, first)
  assert.deepEqual(
    posts.map((post) => post.id),
    original,
  )
  assert.deepEqual([...first.map((post) => post.id)].sort(), [...original].sort())
  assert.notDeepEqual(
    refreshed.map((post) => post.id),
    first.map((post) => post.id),
  )
  assert.notEqual(refreshed[0]?.id, first[0]?.id, 'refresh visibly changes the first video')
  assert.ok(
    preferredPostIds.every((id) => first.slice(0, 5).some((post) => post.id === id)),
    'the four proven clips remain in the opening five-video window',
  )
  assert.ok(
    first.slice(0, 2).some((post) => post.id === 'post-9'),
    'an open prediction is in the first two swipes',
  )

  const rotations = first.map((_, offset) => [
    ...first.slice(offset).map((post) => post.id),
    ...first.slice(0, offset).map((post) => post.id),
  ])
  assert.ok(
    rotations.every((rotation) => rotation.some((id, index) => id !== refreshed[index]?.id)),
    'refresh re-ranks the feed instead of rotating the previous list',
  )

  const consecutiveStarts = Array.from(
    { length: preferredPostIds.length * 2 },
    (_, revision) => orderFeedPosts(posts, { seed: `session:${revision}`, ...options })[0]?.id,
  )
  assert.ok(consecutiveStarts.every((id, index) => index === 0 || id !== consecutiveStarts[index - 1]))
})

test('the four proven vertical clips own the first swipes in randomized order', () => {
  const posts = curatedContent.map((post) => ({
    id: post.id,
    creator: post.creator,
    market: post.id.startsWith('x-'),
  }))
  const predictionPostId = provenFeedPostIds[1]
  const first = orderFeedPosts(posts, {
    seed: 'viewer-a:0',
    preferredPostIds: provenFeedPostIds,
    predictionPostIds: [predictionPostId],
  })
  const refreshed = orderFeedPosts(posts, {
    seed: 'viewer-a:1',
    preferredPostIds: provenFeedPostIds,
    predictionPostIds: [predictionPostId],
  })

  assert.deepEqual(new Set(first.slice(0, 4).map((post) => post.id)), new Set(provenFeedPostIds))
  assert.ok(first.slice(0, 2).some((post) => post.id === predictionPostId))
  assert.notEqual(refreshed[0]?.id, first[0]?.id)
  assert.deepEqual(new Set(refreshed.slice(0, 4).map((post) => post.id)), new Set(provenFeedPostIds))

  const openedHero = orderFeedPosts(posts, {
    seed: 'viewer-a:0',
    preferredPostIds: provenFeedPostIds,
    predictionPostIds: [predictionPostId],
    pinnedPost: posts.find((post) => post.id === provenFeedPostIds[2]),
  })
  assert.equal(openedHero[0]?.id, provenFeedPostIds[2])
  assert.deepEqual(new Set(openedHero.slice(0, 4).map((post) => post.id)), new Set(provenFeedPostIds))
  assert.ok(openedHero.slice(0, 2).some((post) => post.id === predictionPostId))
})

test('feed order avoids adjacent posts from the same creator when another creator is available', () => {
  const posts = [
    { id: 'a-1', creator: 'A', market: false },
    { id: 'a-2', creator: 'A', market: false },
    { id: 'b-1', creator: 'B', market: false },
    { id: 'c-1', creator: 'C', market: false },
    { id: 'prediction', creator: 'D', market: false },
    { id: 'b-2', creator: 'B', market: false },
    { id: 'c-2', creator: 'C', market: false },
  ]
  const ordered = orderFeedPosts(posts, {
    seed: 'creator-diversity:3',
    preferredPostIds: ['a-1', 'a-2', 'b-1', 'c-1'],
    predictionPostIds: ['prediction'],
  })

  assert.ok(ordered.slice(0, 2).some((post) => post.id === 'prediction'))
  assert.ok(['a-1', 'a-2', 'b-1', 'c-1'].every((id) => ordered.slice(0, 5).some((post) => post.id === id)))
  assert.ok(
    ordered.every((post, index) => index === 0 || post.creator !== ordered[index - 1]?.creator),
    'creator diversity is enforced through the full feed when the catalog allows it',
  )
})

test('explicitly opened posts stay first without duplication across hydration', () => {
  const posts = [
    { id: 'one', market: false, version: 1 },
    { id: 'two', market: true, version: 1 },
    { id: 'three', market: false, version: 1 },
  ]
  const pinned = { id: 'external', market: true, version: 1 }
  const first = orderFeedPosts(posts, { seed: 'fixed', pinnedPost: pinned })
  const hydrated = orderFeedPosts(
    posts.map((post) => ({ ...post, version: 2 })),
    { seed: 'fixed', pinnedPost: pinned },
  )

  assert.equal(first[0], pinned)
  assert.equal(new Set(first.map((post) => post.id)).size, first.length)
  assert.deepEqual(
    hydrated.map((post) => post.id),
    first.map((post) => post.id),
  )
})
