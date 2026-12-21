import type { MasonryItemLayout } from './types'

export type NeighborDirection = 'up' | 'down' | 'left' | 'right'

function overlaps(aStart: number, aSize: number, bStart: number, bSize: number): boolean {
  return aStart < bStart + bSize && bStart < aStart + aSize
}

function center(start: number, size: number): number {
  return start + size / 2
}

function scoreNeighbor(
  current: MasonryItemLayout,
  item: MasonryItemLayout,
  direction: NeighborDirection,
): { primary: number; secondary: number } | null {
  if (direction === 'down') {
    const ahead = item.y >= current.y + current.height - 1 || item.y > current.y + 1
    if (!ahead || !overlaps(current.x, current.width, item.x, item.width)) return null
    return {
      primary: item.y - (current.y + current.height),
      secondary: Math.abs(center(item.x, item.width) - center(current.x, current.width)),
    }
  }
  if (direction === 'up') {
    const ahead = item.y + item.height <= current.y + 1 || item.y < current.y - 1
    if (!ahead || !overlaps(current.x, current.width, item.x, item.width)) return null
    return {
      primary: current.y - (item.y + item.height),
      secondary: Math.abs(center(item.x, item.width) - center(current.x, current.width)),
    }
  }
  if (direction === 'right') {
    const ahead = item.x >= current.x + current.width - 1 || item.x > current.x + 1
    if (!ahead || !overlaps(current.y, current.height, item.y, item.height)) return null
    return {
      primary: item.x - (current.x + current.width),
      secondary: Math.abs(center(item.y, item.height) - center(current.y, current.height)),
    }
  }
  const ahead = item.x + item.width <= current.x + 1 || item.x < current.x - 1
  if (!ahead || !overlaps(current.y, current.height, item.y, item.height)) return null
  return {
    primary: current.x - (item.x + item.width),
    secondary: Math.abs(center(item.y, item.height) - center(current.y, current.height)),
  }
}

function fallbackScore(
  current: MasonryItemLayout,
  item: MasonryItemLayout,
  direction: NeighborDirection,
): { primary: number; secondary: number } | null {
  if (direction === 'down' && item.y > current.y) {
    return {
      primary: item.y - current.y,
      secondary: Math.abs(center(item.x, item.width) - center(current.x, current.width)),
    }
  }
  if (direction === 'up' && item.y < current.y) {
    return {
      primary: current.y - item.y,
      secondary: Math.abs(center(item.x, item.width) - center(current.x, current.width)),
    }
  }
  if (direction === 'right' && item.x > current.x) {
    return {
      primary: item.x - current.x,
      secondary: Math.abs(center(item.y, item.height) - center(current.y, current.height)),
    }
  }
  if (direction === 'left' && item.x < current.x) {
    return {
      primary: current.x - item.x,
      secondary: Math.abs(center(item.y, item.height) - center(current.y, current.height)),
    }
  }
  return null
}

function pickBest(
  layout: readonly MasonryItemLayout[],
  current: MasonryItemLayout,
  direction: NeighborDirection,
  score: typeof scoreNeighbor,
): string | null {
  let bestId: string | null = null
  let bestPrimary = Infinity
  let bestSecondary = Infinity

  for (const item of layout) {
    if (item.id === current.id) continue
    const next = score(current, item, direction)
    if (!next) continue
    if (next.primary < bestPrimary - 0.5 || (Math.abs(next.primary - bestPrimary) <= 0.5 && next.secondary < bestSecondary)) {
      bestPrimary = next.primary
      bestSecondary = next.secondary
      bestId = item.id
    }
  }

  return bestId
}

export function findVisualNeighbor(
  layout: readonly MasonryItemLayout[],
  id: string,
  direction: NeighborDirection,
): string | null {
  const current = layout.find((item) => item.id === id)
  if (!current) return null
  return pickBest(layout, current, direction, scoreNeighbor) ?? pickBest(layout, current, direction, fallbackScore)
}
