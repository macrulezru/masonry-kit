import {
  computed,
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type PropType,
  type VNodeRef,
} from 'vue'
import {
  computeEstimatedLayout,
  createMasonryEngine,
  findVisualNeighbor,
  initialVirtualizeCount,
  isVirtualizeActive,
  optionsEqual,
  resolveSsrColumns,
  type MasonryEngine,
  type MasonryItemDescriptor,
  type MasonryItemLayout,
  type MasonryOptions,
  type NeighborDirection,
} from '@macrulez/masonry-kit-core'
import { masonryDefaults } from './config'
import { getItemId } from './itemId'

export interface MasonryGridItem {
  id?: string
  colSpan?: number
  rowSpan?: number
  aspectRatio?: number
  estimatedSize?: number
  chromeMainSize?: number
  order?: number
  [key: string]: unknown
}

let instanceCounter = 0

const visuallyHidden = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: '0',
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: '0',
} as const

const hiddenSlotStyle = {
  visibility: 'hidden',
  pointerEvents: 'none',
} as const

function mergedOptions(options: MasonryOptions): MasonryOptions {
  return {
    ...masonryDefaults,
    ...options,
    virtualize: options.virtualize ?? masonryDefaults.virtualize ?? 'auto',
  }
}

function recycleLimit(visibleCount: number): number {
  return Math.max(24, visibleCount * 2)
}

function descriptorsEqual(a: MasonryItemDescriptor[], b: MasonryItemDescriptor[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.id !== right.id ||
      left.el !== right.el ||
      left.colSpan !== right.colSpan ||
      left.rowSpan !== right.rowSpan ||
      left.aspectRatio !== right.aspectRatio ||
      left.estimatedSize !== right.estimatedSize ||
      left.chromeMainSize !== right.chromeMainSize ||
      left.order !== right.order
    ) {
      return false
    }
  }
  return true
}

export const MasonryGrid = defineComponent({
  name: 'MasonryGrid',
  props: {
    items: { type: Array as PropType<MasonryGridItem[]>, required: true },
    options: { type: Object as PropType<MasonryOptions>, default: () => ({}) },
    sortable: { type: Boolean, default: false },
  },
  emits: ['layout', 'reorder'],
  setup(props, { slots, emit }) {
    const instanceId = `mk-${++instanceCounter}`
    const container = ref<HTMLElement | null>(null)
    const itemEls = new Map<string, HTMLElement>()
    const itemRefCallbacks = new Map<string, VNodeRef>()
    let engine: MasonryEngine | null = null
    let unsubscribe: (() => void) | null = null
    let stopWatchItems: (() => void) | null = null
    let stopWatchOptions: (() => void) | null = null
    let syncScheduled = false
    let lastDescriptors: MasonryItemDescriptor[] | null = null
    const leaveTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const hiddenSeq = new Map<string, number>()
    let hideClock = 0

    const resolved = () => mergedOptions(props.options)
    const virtualizeActive = () => isVirtualizeActive(resolved().virtualize, props.items.length)
    const recycleActive = () => virtualizeActive() && resolved().recycle !== false

    function initialVisibleSet(): Set<string> | null {
      if (!virtualizeActive()) return null
      const count = initialVirtualizeCount(props.items.length, resolvedSsrColumns())
      return new Set(props.items.slice(0, count).map((item) => getItemId(item)))
    }

    const visibleIds = shallowRef<Set<string> | null>(initialVisibleSet())
    const recycledIds = shallowRef<Set<string>>(new Set())
    const hasLaidOut = ref(false)
    const leaving = shallowRef<Map<string, MasonryGridItem>>(new Map())
    const focusedId = ref<string | null>(null)
    const itemCache = new Map<string, MasonryGridItem>()
    let previousIds = new Set<string>()
    let lastLayout: MasonryItemLayout[] = []

    const renderedItems = computed(() => {
      const visible = visibleIds.value
      const recycled = recycledIds.value
      const base =
        visible === null
          ? props.items
          : props.items.filter((item) => {
              const id = getItemId(item)
              if (visible.has(id) || focusedId.value === id) return true
              return recycleActive() && recycled.has(id)
            })
      if (leaving.value.size === 0) return base
      const baseIds = new Set(base.map((item) => getItemId(item)))
      const ghosts = [...leaving.value.values()].filter((item) => !baseIds.has(getItemId(item)))
      return ghosts.length === 0 ? base : [...base, ...ghosts]
    })

    function sameIds(a: Set<string>, b: Set<string>): boolean {
      if (a.size !== b.size) return false
      for (const id of a) if (!b.has(id)) return false
      return true
    }

    function resolvedAnimate(): boolean {
      return resolved().animate ?? true
    }
    function resolvedTransitionDuration(): number {
      return resolved().transitionDuration ?? 250
    }

    function resolvedGap(): { main: number; cross: number } {
      const gap = resolved().gap
      if (typeof gap === 'number') return { main: gap, cross: gap }
      return { main: gap?.main ?? 16, cross: gap?.cross ?? 16 }
    }

    function resolvedSsrColumns(): number {
      const options = resolved()
      const horizontal = options.direction === 'horizontal'
      const laneSpec = horizontal ? options.rows : options.columns
      return resolveSsrColumns(laneSpec, options.ssrColumns)
    }

    function estimatedLayout(): MasonryItemLayout[] | null {
      const options = resolved()
      if (!options.ssrCrossSize || hasLaidOut.value) return null
      return computeEstimatedLayout(
        props.items.map((item) => ({
          id: getItemId(item),
          colSpan: item.colSpan,
          rowSpan: item.rowSpan,
          aspectRatio: item.aspectRatio,
          estimatedSize: item.estimatedSize,
          chromeMainSize: item.chromeMainSize,
          order: item.order,
        })),
        options,
        options.ssrCrossSize,
      ).items
    }

    function trackLeavingItems(nextItems: MasonryGridItem[]) {
      const nextIds = new Set(nextItems.map((item) => getItemId(item)))
      for (const item of nextItems) itemCache.set(getItemId(item), item)

      let additions: Map<string, MasonryGridItem> | null = null
      for (const id of previousIds) {
        if (nextIds.has(id) || leaving.value.has(id)) continue
        if (!itemEls.get(id) || !resolvedAnimate()) continue
        const cached = itemCache.get(id)
        if (!cached) continue

        additions ??= new Map(leaving.value)
        additions.set(id, cached)

        const timer = setTimeout(() => {
          leaveTimers.delete(id)
          const next = new Map(leaving.value)
          next.delete(id)
          leaving.value = next
          itemCache.delete(id)
        }, resolvedTransitionDuration())
        leaveTimers.set(id, timer)
      }
      if (additions) leaving.value = additions

      previousIds = nextIds
    }

    function syncRecyclePool(visible: Set<string>) {
      if (!recycleActive()) {
        if (recycledIds.value.size > 0) recycledIds.value = new Set()
        hiddenSeq.clear()
        return
      }

      const liveIds = new Set(props.items.map((item) => getItemId(item)))
      const next = new Set<string>()
      for (const id of itemEls.keys()) {
        if (!liveIds.has(id) || leaving.value.has(id)) continue
        if (visible.has(id) || focusedId.value === id) {
          hiddenSeq.delete(id)
          continue
        }
        next.add(id)
        if (!hiddenSeq.has(id)) hiddenSeq.set(id, ++hideClock)
      }

      const limit = recycleLimit(visible.size)
      if (next.size > limit) {
        const ranked = [...next].sort((a, b) => (hiddenSeq.get(a) ?? 0) - (hiddenSeq.get(b) ?? 0))
        for (const id of ranked.slice(0, next.size - limit)) {
          next.delete(id)
          hiddenSeq.delete(id)
        }
      }

      if (!sameIds(recycledIds.value, next)) recycledIds.value = next
    }

    function buildDescriptors(): MasonryItemDescriptor[] {
      return props.items.map((item) => {
        const id = getItemId(item)
        return {
          id,
          el: itemEls.get(id),
          colSpan: item.colSpan,
          rowSpan: item.rowSpan,
          aspectRatio: item.aspectRatio,
          estimatedSize: item.estimatedSize,
          chromeMainSize: item.chromeMainSize,
          order: item.order,
        }
      })
    }

    function syncItemsNow() {
      if (!engine) return
      const descriptors = buildDescriptors()
      if (lastDescriptors && descriptorsEqual(lastDescriptors, descriptors)) return
      lastDescriptors = descriptors
      engine.setItems(descriptors)
    }

    function scheduleSyncItems() {
      if (syncScheduled) return
      syncScheduled = true
      queueMicrotask(() => {
        syncScheduled = false
        syncItemsNow()
      })
    }

    function getItemRefCallback(id: string): VNodeRef {
      let callback = itemRefCallbacks.get(id)
      if (callback) return callback
      callback = (el) => {
        if (el === itemEls.get(id)) return
        if (el) {
          itemEls.set(id, el as HTMLElement)
        } else {
          itemEls.delete(id)
          itemRefCallbacks.delete(id)
        }
        if (engine) scheduleSyncItems()
      }
      itemRefCallbacks.set(id, callback)
      return callback
    }

    function bindEngine(nextEngine: MasonryEngine) {
      unsubscribe = nextEngine.on('layout', (payload: { items: MasonryItemLayout[]; visibleIds: string[] }) => {
        hasLaidOut.value = true
        lastLayout = payload.items
        emit('layout', payload.items)
        if (virtualizeActive()) {
          const next = new Set(payload.visibleIds)
          if (focusedId.value) next.add(focusedId.value)
          syncRecyclePool(next)
          if (!visibleIds.value || !sameIds(visibleIds.value, next)) visibleIds.value = next
        } else {
          if (visibleIds.value !== null) visibleIds.value = null
          syncRecyclePool(new Set())
        }
      })
    }

    function createEngine() {
      if (!container.value) return
      visibleIds.value = initialVisibleSet()
      recycledIds.value = new Set()
      hiddenSeq.clear()
      lastDescriptors = null
      previousIds = new Set(props.items.map((item) => getItemId(item)))
      itemCache.clear()
      for (const item of props.items) itemCache.set(getItemId(item), item)
      engine = createMasonryEngine(container.value, resolved())
      bindEngine(engine)
      engine.setFocused?.(focusedId.value)
      syncItemsNow()
    }

    const activeDragId = ref<string | null>(null)
    const liveMessage = ref('')
    const instructionsId = `${instanceId}-instructions`
    const liveRegionId = `${instanceId}-live`

    function announce(message: string) {
      liveMessage.value = message
    }

    function labelFor(id: string, items: MasonryGridItem[]): string {
      const position = items.findIndex((candidate) => getItemId(candidate) === id) + 1
      return `item ${position} of ${items.length}`
    }

    let keyboardDragSnapshot: MasonryGridItem[] | null = null

    function moveItem(items: MasonryGridItem[], id: string, toIndex: number): MasonryGridItem[] {
      const fromIndex = items.findIndex((item) => getItemId(item) === id)
      if (fromIndex === -1) return items
      const next = [...items]
      const [moved] = next.splice(fromIndex, 1)
      next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, moved!)
      return next
    }

    function neighborDirection(key: string): NeighborDirection | null {
      if (key === 'ArrowDown') return 'down'
      if (key === 'ArrowUp') return 'up'
      if (key === 'ArrowRight') return 'right'
      if (key === 'ArrowLeft') return 'left'
      return null
    }

    function resolveMoveIndex(id: string, key: string): number | null {
      const direction = neighborDirection(key)
      if (!direction) return null
      const layout = engine?.getLayout() ?? lastLayout
      const neighborId = layout.length > 0 ? findVisualNeighbor(layout, id, direction) : null
      if (neighborId) {
        const index = props.items.findIndex((item) => getItemId(item) === neighborId)
        return index === -1 ? null : index
      }
      const horizontal = resolved().direction === 'horizontal'
      const forwardKey = horizontal ? 'ArrowRight' : 'ArrowDown'
      const backwardKey = horizontal ? 'ArrowLeft' : 'ArrowUp'
      if (key !== forwardKey && key !== backwardKey) return null
      const currentIndex = props.items.findIndex((candidate) => getItemId(candidate) === id)
      const nextIndex = currentIndex + (key === forwardKey ? 1 : -1)
      if (nextIndex < 0 || nextIndex >= props.items.length) return null
      return nextIndex
    }

    function onItemKeydown(event: KeyboardEvent, item: MasonryGridItem) {
      if (!props.sortable || !engine) return
      const id = getItemId(item)

      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        if (activeDragId.value === id) {
          activeDragId.value = null
          keyboardDragSnapshot = null
          engine.setDragging(null)
          announce(`Dropped ${labelFor(id, props.items)}.`)
        } else if (activeDragId.value === null) {
          activeDragId.value = id
          keyboardDragSnapshot = props.items
          engine.setDragging(id)
          announce(`Picked up ${labelFor(id, props.items)}. Use arrow keys to move, space to drop, escape to cancel.`)
        }
        return
      }

      if (activeDragId.value !== id) return

      if (event.key === 'Escape') {
        event.preventDefault()
        activeDragId.value = null
        engine.setDragging(null)
        if (keyboardDragSnapshot) emit('reorder', keyboardDragSnapshot)
        keyboardDragSnapshot = null
        announce('Reordering cancelled.')
        return
      }

      const nextIndex = resolveMoveIndex(id, event.key)
      if (nextIndex === null) return
      event.preventDefault()
      const reordered = moveItem(props.items, id, nextIndex)
      emit('reorder', reordered)
      announce(`Moved to ${labelFor(id, reordered)}.`)
    }

    function onFocusIn(event: FocusEvent) {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      const item = target.closest('.mk-item')
      if (!(item instanceof HTMLElement) || !container.value?.contains(item)) return
      for (const [id, el] of itemEls) {
        if (el === item) {
          focusedId.value = id
          engine?.setFocused?.(id)
          return
        }
      }
    }

    function onFocusOut(event: FocusEvent) {
      const next = event.relatedTarget
      if (next instanceof Node && container.value?.contains(next)) return
      focusedId.value = null
      engine?.setFocused?.(null)
    }

    onMounted(() => {
      if (!container.value || typeof window === 'undefined') return
      createEngine()
      container.value.addEventListener('focusin', onFocusIn)
      container.value.addEventListener('focusout', onFocusOut)
      stopWatchItems = watch(
        () => props.items,
        (next) => {
          trackLeavingItems(next)
          if (!virtualizeActive()) visibleIds.value = null
          else if (visibleIds.value === null) visibleIds.value = initialVisibleSet()
          syncItemsNow()
        },
        { deep: true },
      )
      stopWatchOptions = watch(
        () => props.options,
        (next, prev) => {
          if (optionsEqual(mergedOptions(next), mergedOptions(prev))) return
          if (engine?.updateOptions) {
            engine.updateOptions(mergedOptions(next))
            if (!virtualizeActive()) visibleIds.value = null
            else if (visibleIds.value === null) visibleIds.value = initialVisibleSet()
            syncItemsNow()
            return
          }
          unsubscribe?.()
          engine?.destroy()
          createEngine()
        },
        { deep: true },
      )
    })

    onBeforeUnmount(() => {
      stopWatchItems?.()
      stopWatchOptions?.()
      unsubscribe?.()
      engine?.destroy()
      container.value?.removeEventListener('focusin', onFocusIn)
      container.value?.removeEventListener('focusout', onFocusOut)
      for (const timer of leaveTimers.values()) clearTimeout(timer)
      leaveTimers.clear()
    })

    return () => {
      const estimate = estimatedLayout()
      const estimateById = estimate ? new Map(estimate.map((rect) => [rect.id, rect])) : null
      const ssrColumns = resolvedSsrColumns()
      const gap = resolvedGap()
      const containerStyle = hasLaidOut.value
        ? {}
        : estimate
          ? {
              position: 'relative',
              height: `${Math.max(0, ...estimate.map((rect) => rect.y + rect.height))}px`,
            }
          : { columns: ssrColumns, columnGap: `${gap.cross}px` }

      return h(
        'div',
        {
          ref: container,
          class: 'mk-grid',
          style: containerStyle,
        },
        [
          ...renderedItems.value.map((item) => {
            const id = getItemId(item)
            const isLeaving = leaving.value.has(id)
            const isHidden =
              recycleActive() &&
              visibleIds.value !== null &&
              !visibleIds.value.has(id) &&
              focusedId.value !== id &&
              !isLeaving
            const estimated = estimateById?.get(id)
            const sortableAttrs = props.sortable
              ? {
                  tabindex: isHidden ? -1 : 0,
                  'aria-roledescription': 'Reorderable item',
                  'aria-describedby': instructionsId,
                  'aria-pressed': activeDragId.value === id ? 'true' : 'false',
                  onKeydown: (event: KeyboardEvent) => onItemKeydown(event, item),
                }
              : {}
            return h(
              'div',
              {
                key: id,
                class: 'mk-item',
                'aria-hidden': isHidden ? 'true' : undefined,
                inert: isHidden ? true : undefined,
                style: {
                  ...(hasLaidOut.value
                    ? {}
                    : estimated
                      ? {
                          position: 'absolute',
                          top: '0',
                          left: '0',
                          width: `${estimated.width}px`,
                          height: `${estimated.height}px`,
                          transform: `translate(${estimated.x}px, ${estimated.y}px)`,
                        }
                      : { breakInside: 'avoid', marginBottom: `${gap.main}px` }),
                  ...(isLeaving ? { pointerEvents: 'none' } : {}),
                  ...(isHidden ? hiddenSlotStyle : {}),
                },
                ref: getItemRefCallback(id),
                ...sortableAttrs,
              },
              slots.item?.({ item }),
            )
          }),
          props.sortable
            ? h(
                'span',
                { id: instructionsId, style: visuallyHidden },
                'Press space or enter to pick up this item. While picked up, use the arrow keys to move it, space or enter to drop it, or escape to cancel.',
              )
            : null,
          props.sortable
            ? h(
                'span',
                { id: liveRegionId, role: 'status', 'aria-live': 'polite', style: visuallyHidden },
                liveMessage.value,
              )
            : null,
        ],
      )
    }
  },
})
