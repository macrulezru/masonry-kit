import { describe, expect, it } from 'vitest'
import { findVisualNeighbor } from '../src/neighbors'
import type { MasonryItemLayout } from '../src/types'

const twoColumn: MasonryItemLayout[] = [
  { id: 'a', x: 0, y: 0, width: 100, height: 80 },
  { id: 'b', x: 110, y: 0, width: 100, height: 40 },
  { id: 'c', x: 0, y: 90, width: 100, height: 50 },
  { id: 'd', x: 110, y: 50, width: 100, height: 70 },
]

describe('findVisualNeighbor', () => {
  it('moves down to the item below in the same column, not the next source index', () => {
    expect(findVisualNeighbor(twoColumn, 'a', 'down')).toBe('c')
    expect(findVisualNeighbor(twoColumn, 'b', 'down')).toBe('d')
  })

  it('moves right to the item in the neighboring column', () => {
    expect(findVisualNeighbor(twoColumn, 'a', 'right')).toBe('b')
  })

  it('returns null at the edge of the layout', () => {
    expect(findVisualNeighbor(twoColumn, 'a', 'up')).toBeNull()
    expect(findVisualNeighbor(twoColumn, 'a', 'left')).toBeNull()
  })
})
