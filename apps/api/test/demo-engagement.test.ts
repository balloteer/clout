import assert from 'node:assert/strict'
import test from 'node:test'
import { createApp } from '../src/app.js'
import { demoPosts } from '../src/fixtures.js'
import { MemoryRepository } from '../src/memory.js'
import { curatedContent, retiredCuratedContent } from '../../../packages/shared/src/curated-content.js'
import { demoCommentPreviews, demoEngagement } from '../../../packages/shared/src/demo-engagement.js'
import { predictionFeedPostIds } from '../../../packages/predictions/scripts/bootstrap-plan.js'

const listen = async () => {
  const repository = new MemoryRepository()
  const { server } = createApp({
    repository,
    origin: 'https://clout.example',
    mode: 'demo',
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Server did not listen')
  return {
    repository,
    request: async (path: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`)
      return { status: response.status, data: (await response.json()) as any }
    },
    close: () =>
      new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  }
}

test('demo engagement is deterministic, source-scaled and gives every active video five varied previews', () => {
  const first = curatedContent[0]
  assert.ok(first)
  assert.deepEqual(demoEngagement(first.id), demoEngagement(first.id))
  assert.ok(demoEngagement(first.id).likes >= 18_000)
  assert.ok(demoEngagement(first.id).comments >= 280)
  assert.ok(demoEngagement('x-source').likes >= 1_200)
  assert.ok(demoEngagement('sample-source').likes >= 350)
  for (const post of curatedContent) {
    const engagement = demoEngagement(post.id)
    const previews = demoCommentPreviews(post.id)
    assert.ok(engagement.likes > 0)
    assert.ok(engagement.comments > 0)
    assert.equal(previews.length, 5)
    assert.equal(new Set(previews.map((comment) => comment.id)).size, 5)
    assert.equal(new Set(previews.map((comment) => comment.name)).size, 5)
    assert.equal(new Set(previews.map((comment) => comment.text)).size, 5)
  }
})

test('every active demo feed post has a reviewed prediction market plan', () => {
  const activePostIds = demoPosts.filter((post) => !post.feedHidden).map((post) => post.id)
  assert.equal(activePostIds.length, 59)
  assert.deepEqual(new Set(predictionFeedPostIds), new Set(activePostIds))
})

test('presentation activity is returned by the API without entering the verified action ledger', async () => {
  const app = await listen()
  const post = curatedContent[0]
  assert.ok(post)
  try {
    const presented = await app.request(`/v1/posts/${post.id}`)
    assert.equal(presented.status, 200)
    assert.deepEqual(presented.data.likes, { count: demoEngagement(post.id).likes, liked: false })
    assert.equal(presented.data.commentCount, demoEngagement(post.id).comments)

    const comments = await app.request(`/v1/posts/${post.id}/comments`)
    assert.equal(comments.status, 200)
    assert.equal(comments.data.comments.length, 5)
    assert.ok(comments.data.comments.every((comment: any) => comment.creator.seekerVerified === false))
    assert.ok(comments.data.comments.every((comment: any) => comment.earlyBacker === false))

    assert.deepEqual(await app.repository.likes(post.id), { count: 0, liked: false })
    assert.deepEqual(await app.repository.listComments(post.id), [])
    assert.deepEqual(await app.repository.listSocialActions(post.id, '9999-12-31T23:59:59.999Z'), [])
  } finally {
    await app.close()
  }
})

test('retired AI posts stay out of discovery while their records remain directly addressable', async () => {
  assert.ok(retiredCuratedContent.length > 0)
  assert.ok(retiredCuratedContent.every((post) => post.tag === 'AI'))
  assert.ok(curatedContent.every((post) => post.tag !== 'AI'))
  const retired = retiredCuratedContent[0]
  assert.ok(retired)
  const aiFixtures = demoPosts.filter((post) => post.tags.includes('ai'))
  assert.ok(aiFixtures.length >= retiredCuratedContent.length)
  assert.ok(aiFixtures.every((post) => post.feedHidden === true))

  const app = await listen()
  try {
    assert.equal(
      (await app.repository.listPosts()).some((post) => post.id === retired.id),
      false,
    )
    assert.equal(
      (await app.repository.listPosts({ includeHidden: true })).some((post) => post.id === retired.id),
      true,
    )
    assert.equal((await app.request(`/v1/posts/${retired.id}`)).status, 200)
    assert.equal(
      (await app.request('/v1/feed')).data.posts.some((post: { id: string }) => post.id === retired.id),
      false,
    )
  } finally {
    await app.close()
  }
})
