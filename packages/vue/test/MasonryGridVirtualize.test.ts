import { h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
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

describe('MasonryGrid — virtualize (mocked engine)', () => {
  it('renders an initial visible batch before the first layout event, instead of an empty grid or every item', async () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const wrapper = mount(MasonryGrid, {
      props: { items, options: { virtualize: true } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()

    const mounted = wrapper.findAll('.mk-item')
    expect(mounted.length).toBeGreaterThan(0)
    expect(mounted.length).toBeLessThan(50)
    expect(lastSetItemsCall()).toHaveLength(50)
    expect(lastSetItemsCall().some((d) => d.el instanceof HTMLElement)).toBe(true)
    expect(lastSetItemsCall().some((d) => d.el === undefined)).toBe(true)

    wrapper.unmount()
  })

  it('keeps previously mounted wrappers in the DOM when they leave the visible window, hiding them instead of unmounting', async () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const wrapper = mount(MasonryGrid, {
      props: { items, options: { virtualize: true } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()
    const initiallyMounted = wrapper.findAll('.mk-item').length
    expect(initiallyMounted).toBeGreaterThan(2)

    layoutHandler()({ items: [], visibleIds: ['item-3', 'item-4'] })
    await nextTick()

    expect(wrapper.findAll('.mk-item')).toHaveLength(initiallyMounted)
    expect(wrapper.text()).toContain('item-3')
    expect(wrapper.text()).toContain('item-4')
    expect(wrapper.text()).toContain('item-0')
    const hidden = wrapper.findAll('.mk-item').find((node) => node.text() === 'item-0')
    expect((hidden!.element as HTMLElement).style.visibility).toBe('hidden')
    const shown = wrapper.findAll('.mk-item').find((node) => node.text() === 'item-3')
    expect((shown!.element as HTMLElement).style.visibility).not.toBe('hidden')
    expect(wrapper.text()).not.toContain('item-40')

    wrapper.unmount()
  })

  it('unmounts off-screen wrappers when recycle is explicitly disabled', async () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const wrapper = mount(MasonryGrid, {
      props: { items, options: { virtualize: true, recycle: false } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()

    layoutHandler()({ items: [], visibleIds: ['item-3', 'item-4'] })
    await nextTick()

    expect(wrapper.findAll('.mk-item')).toHaveLength(2)
    expect(wrapper.text()).toContain('item-3')
    expect(wrapper.text()).toContain('item-4')
    expect(wrapper.text()).not.toContain('item-0')

    wrapper.unmount()
  })

  it('keeps recycled element refs after they leave the window, and drops them when recycle is off', async () => {
    const items = Array.from({ length: 3 }, (_, i) => ({ id: `item-${i}` }))
    const recycled = mount(MasonryGrid, {
      props: { items, options: { virtualize: true } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()

    layoutHandler()({ items: [], visibleIds: ['item-1'] })
    await nextTick()

    const recycledCall = lastSetItemsCall()
    expect(recycledCall.find((d) => d.id === 'item-1')!.el).toBeInstanceOf(HTMLElement)
    expect(recycledCall.find((d) => d.id === 'item-0')!.el).toBeInstanceOf(HTMLElement)
    recycled.unmount()

    engineMock.setItems.mockClear()
    engineMock.on.mockClear()

    const unmounted = mount(MasonryGrid, {
      props: { items, options: { virtualize: true, recycle: false } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()

    layoutHandler()({ items: [], visibleIds: ['item-1'] })
    await nextTick()

    const call = lastSetItemsCall()
    expect(call.find((d) => d.id === 'item-1')!.el).toBeInstanceOf(HTMLElement)
    expect(call.find((d) => d.id === 'item-0')!.el).toBeUndefined()
    expect(call.find((d) => d.id === 'item-2')!.el).toBeUndefined()

    unmounted.unmount()
  })

  it('batches every item mounted in the same patch into a single setItems() call', async () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const wrapper = mount(MasonryGrid, {
      props: { items, options: { virtualize: true } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()
    expect(engineMock.setItems.mock.calls).toHaveLength(1) // the initial, synchronous createEngine() sync

    layoutHandler()({ items: [], visibleIds: Array.from({ length: 10 }, (_, i) => `item-${i + 20}`) })
    await nextTick()

    // 10 previously-unmounted items appear in the same patch — their ref
    // callbacks all fire synchronously, but must collapse into exactly one
    // more setItems() call, not ten.
    expect(engineMock.setItems.mock.calls).toHaveLength(2)
    expect(lastSetItemsCall().filter((d) => d.el instanceof HTMLElement).length).toBeGreaterThanOrEqual(10)

    wrapper.unmount()
  })

  it('does not re-sync when the reported visible set has the same ids as before (order aside)', async () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ id: `item-${i}` }))
    const wrapper = mount(MasonryGrid, {
      props: { items, options: { virtualize: true } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()

    layoutHandler()({ items: [], visibleIds: ['item-1', 'item-2'] })
    await nextTick()
    const callsAfterFirst = engineMock.setItems.mock.calls.length

    // A fresh `Set` with the same members in a different order — a naive
    // `shallowRef` reassignment would still count as "changed" by reference
    // and re-render for nothing.
    layoutHandler()({ items: [], visibleIds: ['item-2', 'item-1'] })
    await nextTick()

    expect(engineMock.setItems.mock.calls).toHaveLength(callsAfterFirst)

    wrapper.unmount()
  })

  it('drops a never-visible item immediately on removal — nothing was ever mounted to animate', async () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}` }))
    const wrapper = mount(MasonryGrid, {
      props: { items, options: { virtualize: true } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()
    layoutHandler()({ items: [], visibleIds: ['item-1'] })
    await nextTick()
    expect(wrapper.text()).not.toContain('item-40')

    await wrapper.setProps({ items: items.filter((item) => item.id !== 'item-40') })
    await nextTick()

    expect(wrapper.text()).not.toContain('item-40') // no leave-ghost — it had no element to animate

    wrapper.unmount()
  })

  it('reuses the same slot DOM node when a card leaves the window and comes back', async () => {
    const { defineComponent, onMounted } = await import('vue')
    const mounts = new Map<string, number>()
    const SlotCard = defineComponent({
      props: { id: { type: String, required: true } },
      setup(props) {
        onMounted(() => {
          mounts.set(props.id, (mounts.get(props.id) ?? 0) + 1)
        })
        return () => props.id
      },
    })

    const items = Array.from({ length: 8 }, (_, i) => ({ id: `item-${i}` }))
    const wrapper = mount(MasonryGrid, {
      props: { items, options: { virtualize: true } },
      slots: { item: ({ item }: { item: { id: string } }) => h(SlotCard, { id: item.id }) },
      attachTo: document.body,
    })
    await nextTick()

    layoutHandler()({ items: [], visibleIds: ['item-0', 'item-1'] })
    await nextTick()
    const firstNode = wrapper.findAll('.mk-item').find((node) => node.text() === 'item-0')!.element
    expect(mounts.get('item-0')).toBe(1)

    layoutHandler()({ items: [], visibleIds: ['item-6', 'item-7'] })
    await nextTick()
    layoutHandler()({ items: [], visibleIds: ['item-0', 'item-1'] })
    await nextTick()

    const returned = wrapper.findAll('.mk-item').find((node) => node.text() === 'item-0')!.element
    expect(returned).toBe(firstNode)
    expect(mounts.get('item-0')).toBe(1)

    wrapper.unmount()
  })

  it('evicts the oldest hidden recycled slots after a long scroll', async () => {
    const items = Array.from({ length: 80 }, (_, i) => ({ id: `item-${i}` }))
    const wrapper = mount(MasonryGrid, {
      props: { items, options: { virtualize: true } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()

    for (let start = 0; start < 80; start += 4) {
      layoutHandler()({
        items: [],
        visibleIds: [`item-${start}`, `item-${start + 1}`, `item-${start + 2}`, `item-${start + 3}`],
      })
      await nextTick()
    }

    const mounted = wrapper.findAll('.mk-item').length
    expect(mounted).toBeLessThan(80)
    expect(mounted).toBeLessThanOrEqual(4 + Math.max(24, 8))
    expect(wrapper.text()).toContain('item-79')
    expect(wrapper.text()).not.toContain('item-0')

    wrapper.unmount()
  })

  it('does not call setItems again when a layout event only changes visibility of already-mounted slots', async () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ id: `item-${i}` }))
    const wrapper = mount(MasonryGrid, {
      props: { items, options: { virtualize: true } },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()

    layoutHandler()({ items: [], visibleIds: items.map((item) => item.id) })
    await nextTick()
    const callsAfterMount = engineMock.setItems.mock.calls.length

    layoutHandler()({ items: [], visibleIds: ['item-0', 'item-1'] })
    await nextTick()

    expect(engineMock.setItems.mock.calls).toHaveLength(callsAfterMount)

    wrapper.unmount()
  })

  it('renders every item unconditionally when virtualize is off, regardless of getVisibleIds', async () => {
    const items = [{ id: 'a' }, { id: 'b' }]
    const wrapper = mount(MasonryGrid, {
      props: { items },
      slots: { item: ({ item }: { item: { id: string } }) => item.id },
      attachTo: document.body,
    })
    await nextTick()

    expect(wrapper.findAll('.mk-item')).toHaveLength(2)

    // Even if a 'layout' event somehow reported a narrower visible set, it's ignored.
    layoutHandler()({ items: [], visibleIds: ['a'] })
    await nextTick()
    expect(wrapper.findAll('.mk-item')).toHaveLength(2)

    wrapper.unmount()
  })
})
