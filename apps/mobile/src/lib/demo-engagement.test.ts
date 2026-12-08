import assert from 'node:assert/strict'
import test from 'node:test'
import retired from '../../../../packages/shared/src/retired-curated-content.json' with { type: 'json' }
import { demoCommentPreviews, demoEngagement } from '../../../../packages/shared/src/demo-engagement.js'
import curated from './curated-content.json' with { type: 'json' }

test('every active curated video has seeded engagement and five distinct preview comments', () => {
  assert.ok(curated.length > 0)
  for (const post of curated) {
    const engagement = demoEngagement(post.id)
    const previews = demoCommentPreviews(post.id)
    assert.ok(engagement.likes > 0)
    assert.ok(engagement.comments > 0)
    assert.equal(previews.length, 5)
    assert.equal(new Set(previews.map((comment) => comment.name)).size, 5)
    assert.equal(new Set(previews.map((comment) => comment.text)).size, 5)
  }
})

test('AI-tagged videos are retired from the active mobile feed catalog', () => {
  assert.equal(
    curated.some((post) => post.tag === 'AI'),
    false,
  )
  assert.ok(retired.length > 0)
  assert.ok(retired.every((post) => post.tag === 'AI'))
})
