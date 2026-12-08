export type DemoCommentPreview = {
  id: string
  name: string
  text: string
}

const names = [
  'maya.mov',
  'leo.cuts',
  'samseesit',
  'ninaonchain',
  'marco.jpg',
  'lucasloops',
  'tessrewatches',
  'anaframed',
  'jules.exe',
  'ryanscrolls',
  'bia.mp4',
  'solsam',
  'camila.cuts',
  'noahframes',
  'linaonline',
  'drewloops',
  'zoewatches',
]
const comments = [
  'okay that ending got me',
  'Had to run this back twice.',
  'the timing is so clean',
  'How did they even pull this off?',
  'This deserves way more reach.',
  'I knew the payoff would be worth it.',
  'That first second is such a good hook.',
  'The replay value on this is wild.',
  'I would have scrolled, then the turn happened.',
  'This is going straight to the group chat.',
  'The tiny detail at the end makes it.',
  'Who else watched it again immediately?',
  'This is exactly my side of the feed.',
  'The cut on that beat was perfect.',
  'Did not expect that at all.',
  'This one is going to travel.',
  'I need the behind the scenes now.',
  'So simple and somehow impossible to skip.',
  'The setup made the ending hit harder.',
]

function stableHash(value: string) {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * Presentation-only activity for the demo catalog. These numbers never enter
 * the verified social-action ledger used to resolve prediction markets.
 */
export function demoEngagement(postId: string) {
  const hash = stableHash(postId)
  if (postId.startsWith('youtube-'))
    return {
      likes: 18_000 + (hash % 64_000),
      comments: 280 + ((hash >>> 8) % 1_520),
    }
  if (postId.startsWith('x-'))
    return {
      likes: 1_200 + (hash % 10_800),
      comments: 45 + ((hash >>> 8) % 555),
    }
  return {
    likes: 350 + (hash % 2_850),
    comments: 12 + ((hash >>> 8) % 169),
  }
}

export function demoCommentPreviews(postId: string): DemoCommentPreview[] {
  const hash = stableHash(postId)
  return Array.from({ length: 5 }, (_, index) => {
    const name = names[(hash + index * 7) % names.length]
    const text = comments[((hash >>> 4) + index * 7) % comments.length]
    return { id: `demo-${postId}-${index}`, name, text }
  })
}
