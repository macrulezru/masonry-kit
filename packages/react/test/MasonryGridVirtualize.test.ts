import { createElement } from 'react'
import * as React from 'react'
import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { createMasonryEngine, engineMock } = vi.hoisted(() => {
  const engineMock = { setItems: vi.fn(), on: vi.fn(() => () => {}), destroy: vi.fn() }
  return { createMasonryEngine: vi.fn(() => engineMock), engineMock }
})
vi.mock('@macrulez/masonry-kit-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@macrulez/masonry-kit-core')>()
  return { ...actual, createMasonryEngine }
})

const { MasonryGrid } = await import('../src/MasonryGrid')

afterEach(() => {
  createMasonryEngine.mockClear()
  engineMock.setItems.mockClear()
  engineMock.on.mockClear()
})

function lastSetItemsCall() {
  return engineMock.setItems.mock.calls.at(-1)![0] as { id: string; el: unknown }[]
}

function layoutHandler() {
  return engineMock.on.mock.calls.find(([event]) => event === 'layout')![1] as (payload: {
    items: unknown[]
    visibleIds: string[]
  }) => void
}

const child = (item: { id: string }) => item.id

describe('MasonryGrid — virtualize (mocked engine)', () => {
  it('renders an initial visible batch before the first layout event, instead of an empty grid or every item', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const { container, unmount } = render(createElement(MasonryGrid, { items, options: { virtualize: true } }, child))

    const mounted = container.querySelectorAll('.mk-item')
    expect(mounted.length).toBeGreaterThan(0)
    expect(mounted.length).toBeLessThan(50)
    expect(lastSetItemsCall()).toHaveLength(50)
    expect(lastSetItemsCall().some((d) => d.el instanceof HTMLElement)).toBe(true)
    expect(lastSetItemsCall().some((d) => d.el === undefined)).toBe(true)

    unmount()
  })

  it('keeps previously mounted wrappers in the DOM when they leave the visible window, hiding them instead of unmounting', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const { container, unmount } = render(createElement(MasonryGrid, { items, options: { virtualize: true } }, child))
    const initiallyMounted = container.querySelectorAll('.mk-item').length
    expect(initiallyMounted).toBeGreaterThan(2)

    act(() => layoutHandler()({ items: [], visibleIds: ['item-3', 'item-4'] }))

    expect(container.querySelectorAll('.mk-item')).toHaveLength(initiallyMounted)
    expect(container.textContent).toContain('item-3')
    expect(container.textContent).toContain('item-4')
    expect(container.textContent).toContain('item-0')
    const hidden = [...container.querySelectorAll('.mk-item')].find(
      (node) => node.textContent === 'item-0',
    ) as HTMLElement
    expect(hidden.style.visibility).toBe('hidden')
    const shown = [...container.querySelectorAll('.mk-item')].find(
      (node) => node.textContent === 'item-3',
    ) as HTMLElement
    expect(shown.style.visibility).not.toBe('hidden')
    expect(container.textContent).not.toContain('item-40')

    unmount()
  })

  it('unmounts off-screen wrappers when recycle is explicitly disabled', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const { container, unmount } = render(
      createElement(MasonryGrid, { items, options: { virtualize: true, recycle: false } }, child),
    )

    act(() => layoutHandler()({ items: [], visibleIds: ['item-3', 'item-4'] }))

    expect(container.querySelectorAll('.mk-item')).toHaveLength(2)
    expect(container.textContent).toContain('item-3')
    expect(container.textContent).toContain('item-4')
    expect(container.textContent).not.toContain('item-0')

    unmount()
  })

  it('keeps recycled element refs after they leave the window, and drops them when recycle is off', () => {
    const items = Array.from({ length: 3 }, (_, i) => ({ id: `item-${i}` }))
    const recycled = render(createElement(MasonryGrid, { items, options: { virtualize: true } }, child))

    act(() => layoutHandler()({ items: [], visibleIds: ['item-1'] }))

    const recycledCall = lastSetItemsCall()
    expect(recycledCall.find((d) => d.id === 'item-1')!.el).toBeInstanceOf(HTMLElement)
    expect(recycledCall.find((d) => d.id === 'item-0')!.el).toBeInstanceOf(HTMLElement)
    recycled.unmount()

    engineMock.setItems.mockClear()
    engineMock.on.mockClear()

    const { unmount } = render(
      createElement(MasonryGrid, { items, options: { virtualize: true, recycle: false } }, child),
    )

    act(() => layoutHandler()({ items: [], visibleIds: ['item-1'] }))

    const call = lastSetItemsCall()
    expect(call.find((d) => d.id === 'item-1')!.el).toBeInstanceOf(HTMLElement)
    expect(call.find((d) => d.id === 'item-0')!.el).toBeUndefined()
    expect(call.find((d) => d.id === 'item-2')!.el).toBeUndefined()

    unmount()
  })

  it('batches every item mounted in the same commit into a single setItems() call', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const { unmount } = render(createElement(MasonryGrid, { items, options: { virtualize: true } }, child))
    expect(engineMock.setItems.mock.calls).toHaveLength(1) // the initial, synchronous engine-creation sync

    act(() => layoutHandler()({ items: [], visibleIds: Array.from({ length: 10 }, (_, i) => `item-${i + 20}`) }))

    // 10 previously-unmounted items appear in the same commit — their ref
    // callbacks all fire synchronously, but must collapse into exactly one
    // more setItems() call, not ten.
    expect(engineMock.setItems.mock.calls).toHaveLength(2)
    expect(lastSetItemsCall().filter((d) => d.el instanceof HTMLElement).length).toBeGreaterThanOrEqual(10)

    unmount()
  })

  it('does not re-sync when the reported visible set has the same ids as before (order aside)', () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ id: `item-${i}` }))
    const { unmount } = render(createElement(MasonryGrid, { items, options: { virtualize: true } }, child))

    act(() => layoutHandler()({ items: [], visibleIds: ['item-1', 'item-2'] }))
    const callsAfterFirst = engineMock.setItems.mock.calls.length

    // A fresh `Set` with the same members in a different order — a naive
    // state reassignment would still count as "changed" by reference and
    // re-render for nothing.
    act(() => layoutHandler()({ items: [], visibleIds: ['item-2', 'item-1'] }))

    expect(engineMock.setItems.mock.calls).toHaveLength(callsAfterFirst)

    unmount()
  })

  it('drops a never-visible item immediately on removal — nothing was ever mounted to animate', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const options = { virtualize: true }
    const { container, rerender, unmount } = render(createElement(MasonryGrid, { items, options }, child))
    act(() => layoutHandler()({ items: [], visibleIds: ['item-1'] }))
    expect(container.textContent).not.toContain('item-40')

    act(() =>
      rerender(createElement(MasonryGrid, { items: items.filter((item) => item.id !== 'item-40'), options }, child)),
    )

    expect(container.textContent).not.toContain('item-40')

    unmount()
  })

  it('reuses the same slot DOM node when a card leaves the window and comes back', () => {
    const mounts = new Map<string, number>()
    function SlotCard({ id }: { id: string }) {
      React.useEffect(() => {
        mounts.set(id, (mounts.get(id) ?? 0) + 1)
      }, [id])
      return id
    }

    const items = Array.from({ length: 8 }, (_, i) => ({ id: `item-${i}` }))
    const { container, unmount } = render(
      createElement(MasonryGrid, { items, options: { virtualize: true } }, (item) =>
        createElement(SlotCard, { id: item.id }),
      ),
    )

    act(() => layoutHandler()({ items: [], visibleIds: ['item-0', 'item-1'] }))
    const firstNode = [...container.querySelectorAll('.mk-item')].find((node) => node.textContent === 'item-0')
    expect(mounts.get('item-0')).toBe(1)

    act(() => layoutHandler()({ items: [], visibleIds: ['item-6', 'item-7'] }))
    act(() => layoutHandler()({ items: [], visibleIds: ['item-0', 'item-1'] }))

    const returned = [...container.querySelectorAll('.mk-item')].find((node) => node.textContent === 'item-0')
    expect(returned).toBe(firstNode)
    expect(mounts.get('item-0')).toBe(1)

    unmount()
  })

  it('evicts the oldest hidden recycled slots after a long scroll', () => {
    const items = Array.from({ length: 80 }, (_, i) => ({ id: `item-${i}` }))
    const { container, unmount } = render(createElement(MasonryGrid, { items, options: { virtualize: true } }, child))

    for (let start = 0; start < 80; start += 4) {
      act(() =>
        layoutHandler()({
          items: [],
          visibleIds: [`item-${start}`, `item-${start + 1}`, `item-${start + 2}`, `item-${start + 3}`],
        }),
      )
    }

    const mounted = container.querySelectorAll('.mk-item').length
    expect(mounted).toBeLessThan(80)
    expect(mounted).toBeLessThanOrEqual(4 + Math.max(24, 8))
    expect(container.textContent).toContain('item-79')
    expect(container.textContent).not.toContain('item-0')

    unmount()
  })

  it('does not call setItems again when a layout event only changes visibility of already-mounted slots', () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ id: `item-${i}` }))
    const { unmount } = render(createElement(MasonryGrid, { items, options: { virtualize: true } }, child))

    act(() => layoutHandler()({ items: [], visibleIds: items.map((item) => item.id) }))
    const callsAfterMount = engineMock.setItems.mock.calls.length

    act(() => layoutHandler()({ items: [], visibleIds: ['item-0', 'item-1'] }))

    expect(engineMock.setItems.mock.calls).toHaveLength(callsAfterMount)

    unmount()
  })

  it('renders every item unconditionally when virtualize is off, regardless of getVisibleIds', () => {
    const items = [{ id: 'a' }, { id: 'b' }]
    const { container, unmount } = render(createElement(MasonryGrid, { items }, child))

    expect(container.querySelectorAll('.mk-item')).toHaveLength(2)

    // Even if a 'layout' event somehow reported a narrower visible set, it's ignored.
    act(() => layoutHandler()({ items: [], visibleIds: ['a'] }))
    expect(container.querySelectorAll('.mk-item')).toHaveLength(2)

    unmount()
  })
})
