export type FeedFilter = 'for-you' | 'following' | 'markets'

/** Reviewed, native-portrait clips from creators with proven short-form reach. */
export const provenFeedPostIds = [
  'youtube-_72h8SbCgqE',
  'youtube-HKdAMTdCcwA',
  'youtube-UW2tv5OOpgI',
  'youtube-8nlWfe0Ja7k',
] as const

type FeedOrderOptions<T> = {
  seed: string
  predictionPostIds?: readonly string[]
  preferredPostIds?: readonly string[]
  pinnedPost?: T
}

function feedRank(seed: string, id: string) {
  let hash = 0x811c9dc5
  const input = `${seed}\0${id}`
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function feedSeedParts(seed: string) {
  const separator = seed.lastIndexOf(':')
  const revision = Number(seed.slice(separator + 1))
  return separator >= 0 && Number.isSafeInteger(revision) && revision >= 0
    ? { base: seed.slice(0, separator), revision }
    : { base: seed, revision: 0 }
}

function rankForRevision<T extends { id: string }>(items: readonly T[], baseSeed: string, revision: number) {
  const rankingSeed = `${baseSeed}:${revision}`
  const ranked = [...items].sort(
    (left, right) =>
      feedRank(rankingSeed, left.id) - feedRank(rankingSeed, right.id) || left.id.localeCompare(right.id),
  )
  if (ranked.length < 2) return ranked

  // A refresh must visibly start somewhere new. The rest of the list still gets
  // a fresh seeded ranking instead of merely rotating the previous order.
  const firstCycle = [...items].sort(
    (left, right) =>
      feedRank(`${baseSeed}:first`, left.id) - feedRank(`${baseSeed}:first`, right.id) ||
      left.id.localeCompare(right.id),
  )
  const firstId = firstCycle[revision % firstCycle.length]?.id
  const firstIndex = ranked.findIndex((item) => item.id === firstId)
  if (firstIndex > 0) ranked.unshift(...ranked.splice(firstIndex, 1))
  return ranked
}

function creatorOf(post: { creator?: string }) {
  return post.creator?.trim() || undefined
}

/** Keep adjacent creator repeats out when another remaining creator can fill the slot. */
function diversifyCreators<T extends { creator?: string }>(items: T[], startAt = 1) {
  for (let index = Math.max(1, startAt); index < items.length; index++) {
    const previousCreator = creatorOf(items[index - 1]!)
    if (!previousCreator || creatorOf(items[index]!) !== previousCreator) continue
    const replacement = items.findIndex(
      (post, candidateIndex) => candidateIndex > index && creatorOf(post) !== previousCreator,
    )
    if (replacement > index) [items[index], items[replacement]] = [items[replacement]!, items[index]!]
  }
  return items
}

/**
 * Freeze a pseudo-random feed order for one session/revision. The same IDs and
 * seed always produce the same order, so likes and API hydration cannot move
 * the video under the viewer.
 */
export function orderFeedPosts<T extends { id: string; market: boolean; creator?: string }>(
  posts: readonly T[],
  { seed, predictionPostIds = [], preferredPostIds = [], pinnedPost }: FeedOrderOptions<T>,
): T[] {
  const byId = new Map<string, T>()
  if (pinnedPost) byId.set(pinnedPost.id, pinnedPost)
  for (const post of posts) if (!byId.has(post.id)) byId.set(post.id, post)

  const { base: baseSeed, revision } = feedSeedParts(seed)
  const values = [...byId.values()]
  const preferredIds = new Set(preferredPostIds)
  const preferred = rankForRevision(
    values.filter((post) => preferredIds.has(post.id)),
    `${baseSeed}:preferred`,
    revision,
  )
  const regular = rankForRevision(
    values.filter((post) => !preferredIds.has(post.id)),
    `${baseSeed}:regular`,
    revision,
  )
  const ordered = [...preferred, ...regular]
  if (pinnedPost) {
    const pinnedIndex = ordered.findIndex((post) => post.id === pinnedPost.id)
    if (pinnedIndex > 0) ordered.unshift(...ordered.splice(pinnedIndex, 1))
  }

  const predictionIds = new Set(predictionPostIds)
  const availablePredictions = predictionPostIds.map((id) => byId.get(id)).filter((post): post is T => !!post)
  const preferredPrediction = availablePredictions.find((post) => preferredIds.has(post.id))
  const prediction = preferredPrediction ?? availablePredictions[0]
  if (prediction && ordered.length > 1 && pinnedPost?.id !== prediction.id) {
    if (!pinnedPost) {
      const predictionCreator = creatorOf(prediction)
      const preferredLeads = preferred.filter((post) => post.id !== prediction.id)
      const possibleLeads = preferredLeads.length
        ? preferredLeads
        : ordered.filter((post) => post.id !== prediction.id)
      const distinctLeads = possibleLeads.filter(
        (post) => !predictionCreator || creatorOf(post) !== predictionCreator,
      )
      const leadPool = distinctLeads.length ? distinctLeads : possibleLeads
      const lead = rankForRevision(leadPool, `${baseSeed}:lead:${prediction.id}`, revision)[0]
      if (lead) {
        const leadIndex = ordered.findIndex((post) => post.id === lead.id)
        if (leadIndex > 0) ordered.unshift(...ordered.splice(leadIndex, 1))
      }
    }

    const predictionIndex = ordered.findIndex((post) => post.id === prediction.id)
    if (predictionIndex > 1) {
      ordered.splice(1, 0, ...ordered.splice(predictionIndex, 1))
    }
  }

  // Index 1 is reserved for an open prediction when one exists. Keep that
  // contract while de-duplicating creators through the remainder of the feed.
  const predictionLockedAtOne = ordered[1] && predictionIds.has(ordered[1].id)
  return diversifyCreators(ordered, predictionLockedAtOne ? 2 : 1)
}

/** Keep both kinds of content discoverable, beginning with an existing market. */
export function interleaveMarkets<T extends { market: boolean }>(posts: readonly T[]): T[] {
  const markets = posts.filter((post) => post.market)
  const videos = posts.filter((post) => !post.market)
  const result: T[] = []
  for (let index = 0; index < Math.max(markets.length, videos.length); index++) {
    if (markets[index]) result.push(markets[index])
    if (videos[index]) result.push(videos[index])
  }
  return result
}

export function filterFeedPosts<T extends { id: string; market: boolean; creator: string }>(
  posts: readonly T[],
  filter: FeedFilter,
  following: readonly string[],
  predictionPostIds: readonly string[] = [],
): T[] {
  const predictionIds = new Set(predictionPostIds)
  return posts.filter((post) =>
    filter === 'markets'
      ? post.market || predictionIds.has(post.id)
      : filter === 'following'
        ? following.includes(post.creator)
        : true,
  )
}

/** Keep the preview catalog available when the API returns only hosted posts. */
export function mergePreviewFeed<T extends { id: string; market: boolean }>(
  preview: readonly T[],
  live: readonly T[],
): T[] {
  const liveById = new Map(live.map((post) => [post.id, post]))
  const result = preview.map((post) => liveById.get(post.id) ?? post)
  const seen = new Set(result.map((post) => post.id))
  for (const post of live) {
    if (seen.has(post.id)) continue
    seen.add(post.id)
    result.push(post)
  }
  return interleaveMarkets(result)
}
