export type FeedHoldRegion = 'left' | 'details' | 'right'

export function feedHoldRegion(locationX: number, width: number): FeedHoldRegion {
  if (!Number.isFinite(locationX) || !Number.isFinite(width) || width <= 0) return 'details'
  if (locationX < width * 0.3) return 'left'
  if (locationX > width * 0.7) return 'right'
  return 'details'
}
