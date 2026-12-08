import assert from 'node:assert/strict'
import test from 'node:test'
import { feedHoldRegion } from './feed-gestures.js'

test('feed holds reserve the center for details and both sides for 2x playback', () => {
  assert.equal(feedHoldRegion(0, 100), 'left')
  assert.equal(feedHoldRegion(29.9, 100), 'left')
  assert.equal(feedHoldRegion(30, 100), 'details')
  assert.equal(feedHoldRegion(50, 100), 'details')
  assert.equal(feedHoldRegion(70, 100), 'details')
  assert.equal(feedHoldRegion(70.1, 100), 'right')
  assert.equal(feedHoldRegion(100, 100), 'right')
})

test('feed holds fail safely into the details region when geometry is unavailable', () => {
  assert.equal(feedHoldRegion(Number.NaN, 100), 'details')
  assert.equal(feedHoldRegion(10, 0), 'details')
})
