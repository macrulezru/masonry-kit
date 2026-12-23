import { describe, expect, it } from 'vitest'
import { computeEstimatedLayout } from '../src/estimate-layout'

describe('computeEstimatedLayout', () => {
  it('packs items from estimated sizes using the same skyline rules as the live engine', () => {
    const { items, totalMainSize } = computeEstimatedLayout(
      [
        { id: 'a', estimatedSize: 100 },
        { id: 'b', estimatedSize: 40 },
      ],
      { columns: 2, gap: 10 },
      510,
    )

    expect(items.find((item) => item.id === 'a')).toMatchObject({ x: 0, y: 0, height: 100 })
    expect(items.find((item) => item.id === 'b')).toMatchObject({ y: 0, height: 40 })
    expect(totalMainSize).toBe(100)
  })

  it('adds chromeMainSize on top of an aspectRatio estimate', () => {
    const { items } = computeEstimatedLayout(
      [{ id: 'a', aspectRatio: 2 }],
      { columns: 1, gap: 0, chromeMainSize: 40 },
      500,
    )
    expect(items[0]!.height).toBe(290)
  })

  it('passes crossSize through to estimateSize', () => {
    const estimateSize = (item: { id: string }, crossSize: number) => {
      expect(item.id).toBe('a')
      expect(crossSize).toBe(500)
      return 80
    }
    const { items } = computeEstimatedLayout([{ id: 'a' }], { columns: 1, gap: 0, estimateSize }, 500)
    expect(items[0]!.height).toBe(80)
  })
})
