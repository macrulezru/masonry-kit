import {
  createElement,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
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

export interface MasonryGridProps {
  items: MasonryGridItem[]
  options?: MasonryOptions
  sortable?: boolean
  onLayout?: (items: MasonryItemLayout[]) => void
  onReorder?: (items: MasonryGridItem[]) => void
  children: (item: MasonryGridItem) => ReactNode
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

function withVirtualizeDefault(options: MasonryOptions): MasonryOptions {
  return { ...options, virtualize: options.virtualize ?? 'auto' }
}

function useStableOptions(options: MasonryOptions): MasonryOptions {
  const resolved = withVirtualizeDefault(options)
  const ref = useRef(resolved)
  if (!optionsEqual(ref.current, resolved)) ref.current = resolved
  return ref.current
}

const visuallyHidden: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
}

const hiddenSlotStyle: CSSProperties = {
  visibility: 'hidden',
  pointerEvents: 'none',
}

function sameIds(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const id of a) if (!b.has(id)) return false
  return true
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

function resolvedAnimate(options: MasonryOptions): boolean {
  return options.animate ?? true
}
function resolvedTransitionDuration(options: MasonryOptions): number {
  return options.transitionDuration ?? 250
}

function resolvedGap(options: MasonryOptions): { main: number; cross: number } {
  const gap = options.gap
  if (typeof gap === 'number') return { main: gap, cross: gap }
  return { main: gap?.main ?? 16, cross: gap?.cross ?? 16 }
}

function resolvedSsrColumns(options: MasonryOptions): number {
  const horizontal = options.direction === 'horizontal'
  const laneSpec = horizontal ? options.rows : options.columns
  return resolveSsrColumns(laneSpec, options.ssrColumns)
}

function initialVisibleSet(items: MasonryGridItem[], options: MasonryOptions): Set<string> | null {
  if (!isVirtualizeActive(options.virtualize, items.length)) return null
  const count = initialVirtualizeCount(items.length, resolvedSsrColumns(options))
  return new Set(items.slice(0, count).map((item) => getItemId(item)))
}

function moveItem(items: MasonryGridItem[], id: string, toIndex: number): MasonryGridItem[] {
  const fromIndex = items.findIndex((item) => getItemId(item) === id)
  if (fromIndex === -1) return items
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, moved!)
  return next
}

function labelFor(id: string, items: MasonryGridItem[]): string {
  const position = items.findIndex((candidate) => getItemId(candidate) === id) + 1
  return `item ${position} of ${items.length}`
}

function neighborDirection(key: string): NeighborDirection | null {
  if (key === 'ArrowDown') return 'down'
  if (key === 'ArrowUp') return 'up'
  if (key === 'ArrowRight') return 'right'
  if (key === 'ArrowLeft') return 'left'
  return null
}

export function MasonryGrid(props: MasonryGridProps) {
  const { items, options: optionsProp = {}, sortable = false, onLayout, onReorder, children } = props
  const options = useStableOptions(optionsProp)
  const instanceId = useId()
  const instructionsId = `${instanceId}-instructions`
  const liveRegionId = `${instanceId}-live`
  const [containerNode, setContainerNode] = useState<HTMLElement | null>(null)
  const containerNodeRef = useRef<HTMLElement | null>(null)
  containerNodeRef.current = containerNode

  const itemEls = useRef(new Map<string, HTMLElement>())
  const engineRef = useRef<MasonryEngine | null>(null)
  const lastLayoutRef = useRef<MasonryItemLayout[]>([])
  const lastDescriptors = useRef<MasonryItemDescriptor[] | null>(null)
  const hiddenSeq = useRef(new Map<string, number>())
  const hideClock = useRef(0)

  const [hasLaidOut, setHasLaidOut] = useState(false)
  const [visibleIds, setVisibleIds] = useState<Set<string> | null>(() => initialVisibleSet(items, options))
  const [recycledIds, setRecycledIds] = useState<Set<string>>(new Set())
  const [leaving, setLeaving] = useState<Map<string, MasonryGridItem>>(new Map())
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const itemCache = useRef(new Map<string, MasonryGridItem>())
  const previousIds = useRef(new Set<string>())

  const itemsRef = useRef(items)
  itemsRef.current = items
  const optionsRef = useRef(options)
  optionsRef.current = options
  const onReorderRef = useRef(onReorder)
  onReorderRef.current = onReorder
  const onLayoutRef = useRef(onLayout)
  onLayoutRef.current = onLayout
  const focusedIdRef = useRef(focusedId)
  focusedIdRef.current = focusedId
  const leavingRef = useRef(leaving)
  leavingRef.current = leaving
  const recycledIdsRef = useRef(recycledIds)
  recycledIdsRef.current = recycledIds

  const virtualizeActive = isVirtualizeActive(options.virtualize, items.length)
  const recycleActive = virtualizeActive && options.recycle !== false

  const renderedItems = useMemo(() => {
    const base =
      visibleIds === null
        ? items
        : items.filter((item) => {
            const id = getItemId(item)
            if (visibleIds.has(id) || focusedId === id) return true
            return recycleActive && recycledIds.has(id)
          })
    if (leaving.size === 0) return base
    const baseIds = new Set(base.map((item) => getItemId(item)))
    const ghosts = [...leaving.values()].filter((item) => !baseIds.has(getItemId(item)))
    return ghosts.length === 0 ? base : [...base, ...ghosts]
  }, [items, visibleIds, leaving, focusedId, recycledIds, recycleActive])

  function syncRecyclePool(visible: Set<string>) {
    const currentOptions = optionsRef.current
    const active =
      isVirtualizeActive(currentOptions.virtualize, itemsRef.current.length) && currentOptions.recycle !== false
    if (!active) {
      if (recycledIdsRef.current.size > 0) setRecycledIds(new Set())
      hiddenSeq.current.clear()
      return
    }

    const liveIds = new Set(itemsRef.current.map((item) => getItemId(item)))
    const next = new Set<string>()
    for (const id of itemEls.current.keys()) {
      if (!liveIds.has(id) || leavingRef.current.has(id)) continue
      if (visible.has(id) || focusedIdRef.current === id) {
        hiddenSeq.current.delete(id)
        continue
      }
      next.add(id)
      if (!hiddenSeq.current.has(id)) hiddenSeq.current.set(id, ++hideClock.current)
    }

    const limit = recycleLimit(visible.size)
    if (next.size > limit) {
      const ranked = [...next].sort((a, b) => (hiddenSeq.current.get(a) ?? 0) - (hiddenSeq.current.get(b) ?? 0))
      for (const id of ranked.slice(0, next.size - limit)) {
        next.delete(id)
        hiddenSeq.current.delete(id)
      }
    }

    if (!sameIds(recycledIdsRef.current, next)) setRecycledIds(next)
  }

  function syncItemsNow() {
    const engine = engineRef.current
    if (!engine) return
    const descriptors: MasonryItemDescriptor[] = itemsRef.current.map((item) => {
      const id = getItemId(item)
      return {
        id,
        el: itemEls.current.get(id),
        colSpan: item.colSpan,
        rowSpan: item.rowSpan,
        aspectRatio: item.aspectRatio,
        estimatedSize: item.estimatedSize,
        chromeMainSize: item.chromeMainSize,
        order: item.order,
      }
    })
    if (lastDescriptors.current && descriptorsEqual(lastDescriptors.current, descriptors)) return
    lastDescriptors.current = descriptors
    engine.setItems(descriptors)
  }

  const lastDiffedItems = useRef<MasonryGridItem[] | null>(null)
  if (lastDiffedItems.current !== items) {
    lastDiffedItems.current = items
    const nextIds = new Set(items.map((item) => getItemId(item)))
    for (const item of items) itemCache.current.set(getItemId(item), item)

    let additions: Map<string, MasonryGridItem> | null = null
    for (const id of previousIds.current) {
      if (nextIds.has(id) || leaving.has(id)) continue
      if (!itemEls.current.get(id) || !resolvedAnimate(options)) continue
      const cached = itemCache.current.get(id)
      if (!cached) continue
      additions ??= new Map(leaving)
      additions.set(id, cached)
    }
    if (additions) setLeaving(additions)

    previousIds.current = nextIds
  }

  const scheduledLeaveIds = useRef(new Set<string>())
  const leaveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  useEffect(() => {
    for (const id of leaving.keys()) {
      if (scheduledLeaveIds.current.has(id)) continue
      scheduledLeaveIds.current.add(id)
      const timer = setTimeout(() => {
        scheduledLeaveIds.current.delete(id)
        leaveTimers.current.delete(id)
        setLeaving((prev) => {
          const next = new Map(prev)
          next.delete(id)
          return next
        })
        itemCache.current.delete(id)
      }, resolvedTransitionDuration(optionsRef.current))
      leaveTimers.current.set(id, timer)
    }
    for (const id of scheduledLeaveIds.current) {
      if (!leaving.has(id)) scheduledLeaveIds.current.delete(id)
    }
  }, [leaving])

  useEffect(() => {
    return () => {
      for (const timer of leaveTimers.current.values()) clearTimeout(timer)
    }
  }, [])

  useIsomorphicLayoutEffect(() => {
    if (!containerNode) return
    previousIds.current = new Set(itemsRef.current.map((item) => getItemId(item)))
    itemCache.current.clear()
    for (const item of itemsRef.current) itemCache.current.set(getItemId(item), item)
    lastDescriptors.current = null
    hiddenSeq.current.clear()
    setRecycledIds(new Set())

    const engine = createMasonryEngine(containerNode, options)
    engineRef.current = engine
    const unsubscribe = engine.on('layout', (payload: { items: MasonryItemLayout[]; visibleIds: string[] }) => {
      setHasLaidOut(true)
      lastLayoutRef.current = payload.items
      onLayoutRef.current?.(payload.items)
      if (isVirtualizeActive(optionsRef.current.virtualize, itemsRef.current.length)) {
        const next = new Set(payload.visibleIds)
        if (focusedIdRef.current) next.add(focusedIdRef.current)
        syncRecyclePool(next)
        setVisibleIds((prev) => (prev && sameIds(prev, next) ? prev : next))
      } else {
        setVisibleIds((prev) => (prev === null ? prev : null))
        syncRecyclePool(new Set())
      }
    })

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      const item = target.closest('.mk-item')
      if (!(item instanceof HTMLElement) || !containerNode.contains(item)) return
      for (const [id, el] of itemEls.current) {
        if (el === item) {
          setFocusedId(id)
          engine.setFocused?.(id)
          return
        }
      }
    }
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget
      if (next instanceof Node && containerNode.contains(next)) return
      setFocusedId(null)
      engine.setFocused?.(null)
    }
    containerNode.addEventListener('focusin', onFocusIn)
    containerNode.addEventListener('focusout', onFocusOut)
    engine.setFocused?.(focusedIdRef.current)

    return () => {
      unsubscribe()
      containerNode.removeEventListener('focusin', onFocusIn)
      containerNode.removeEventListener('focusout', onFocusOut)
      engine.destroy()
      engineRef.current = null
    }
  }, [containerNode])

  useIsomorphicLayoutEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.updateOptions?.(options)
    if (!isVirtualizeActive(options.virtualize, itemsRef.current.length)) {
      setVisibleIds((prev) => (prev === null ? prev : null))
    }
  }, [options])

  useIsomorphicLayoutEffect(() => {
    syncItemsNow()
  }, [containerNode, options, renderedItems, items])

  const [activeDragId, setActiveDragId] = useState<string | null>(null)
  const [liveMessage, setLiveMessage] = useState('')
  const keyboardDragSnapshotRef = useRef<MasonryGridItem[] | null>(null)

  function announce(message: string) {
    setLiveMessage(message)
  }

  function resolveMoveIndex(id: string, key: string): number | null {
    const direction = neighborDirection(key)
    if (!direction) return null
    const layout = engineRef.current?.getLayout() ?? lastLayoutRef.current
    const neighborId = layout.length > 0 ? findVisualNeighbor(layout, id, direction) : null
    if (neighborId) {
      const index = items.findIndex((item) => getItemId(item) === neighborId)
      return index === -1 ? null : index
    }
    const horizontal = options.direction === 'horizontal'
    const forwardKey = horizontal ? 'ArrowRight' : 'ArrowDown'
    const backwardKey = horizontal ? 'ArrowLeft' : 'ArrowUp'
    if (key !== forwardKey && key !== backwardKey) return null
    const currentIndex = items.findIndex((candidate) => getItemId(candidate) === id)
    const nextIndex = currentIndex + (key === forwardKey ? 1 : -1)
    if (nextIndex < 0 || nextIndex >= items.length) return null
    return nextIndex
  }

  function onItemKeydown(event: ReactKeyboardEvent, item: MasonryGridItem) {
    if (!sortable || !engineRef.current) return
    const id = getItemId(item)

    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      if (activeDragId === id) {
        setActiveDragId(null)
        keyboardDragSnapshotRef.current = null
        engineRef.current.setDragging(null)
        announce(`Dropped ${labelFor(id, items)}.`)
      } else if (activeDragId === null) {
        setActiveDragId(id)
        keyboardDragSnapshotRef.current = items
        engineRef.current.setDragging(id)
        announce(`Picked up ${labelFor(id, items)}. Use arrow keys to move, space to drop, escape to cancel.`)
      }
      return
    }

    if (activeDragId !== id) return

    if (event.key === 'Escape') {
      event.preventDefault()
      setActiveDragId(null)
      engineRef.current.setDragging(null)
      if (keyboardDragSnapshotRef.current) onReorderRef.current?.(keyboardDragSnapshotRef.current)
      keyboardDragSnapshotRef.current = null
      announce('Reordering cancelled.')
      return
    }

    const nextIndex = resolveMoveIndex(id, event.key)
    if (nextIndex === null) return
    event.preventDefault()
    const reordered = moveItem(items, id, nextIndex)
    onReorderRef.current?.(reordered)
    announce(`Moved to ${labelFor(id, reordered)}.`)
  }

  function onContainerFocusIn(event: ReactFocusEvent<HTMLDivElement>) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const item = target.closest('.mk-item')
    if (!(item instanceof HTMLElement)) return
    for (const [id, el] of itemEls.current) {
      if (el === item) {
        setFocusedId(id)
        engineRef.current?.setFocused?.(id)
        return
      }
    }
  }

  const estimate =
    !hasLaidOut && options.ssrCrossSize
      ? computeEstimatedLayout(
          items.map((item) => ({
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
        )
      : null
  const estimateById = estimate ? new Map(estimate.items.map((rect) => [rect.id, rect])) : null
  const gap = resolvedGap(options)

  const itemChildren = renderedItems.map((item) => {
    const id = getItemId(item)
    const isLeaving = leaving.has(id)
    const isHidden = recycleActive && visibleIds !== null && !visibleIds.has(id) && focusedId !== id && !isLeaving
    const estimated = estimateById?.get(id)
    const sortableAttrs = sortable
      ? {
          tabIndex: isHidden ? -1 : 0,
          'aria-roledescription': 'Reorderable item',
          'aria-describedby': instructionsId,
          'aria-pressed': activeDragId === id ? 'true' : 'false',
          onKeyDown: (event: ReactKeyboardEvent) => onItemKeydown(event, item),
        }
      : {}
    return createElement(
      'div',
      {
        key: id,
        className: 'mk-item',
        'aria-hidden': isHidden ? true : undefined,
        inert: isHidden ? true : undefined,
        style: {
          ...(hasLaidOut
            ? {}
            : estimated
              ? {
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: estimated.width,
                  height: estimated.height,
                  transform: `translate(${estimated.x}px, ${estimated.y}px)`,
                }
              : { breakInside: 'avoid', marginBottom: `${gap.main}px` }),
          ...(isLeaving ? { pointerEvents: 'none' } : {}),
          ...(isHidden ? hiddenSlotStyle : {}),
        },
        ref: (el: HTMLElement | null) => {
          if (el) itemEls.current.set(id, el)
          else itemEls.current.delete(id)
        },
        ...sortableAttrs,
      },
      children(item),
    )
  })

  return createElement(
    'div',
    {
      ref: setContainerNode,
      className: 'mk-grid',
      onFocus: onContainerFocusIn,
      style: hasLaidOut
        ? undefined
        : estimate
          ? {
              position: 'relative',
              height: Math.max(0, ...estimate.items.map((rect) => rect.y + rect.height)),
            }
          : { columns: resolvedSsrColumns(options), columnGap: `${gap.cross}px` },
    },
    [
      ...itemChildren,
      sortable
        ? createElement(
            'span',
            { key: '__mk_instructions', id: instructionsId, style: visuallyHidden },
            'Press space or enter to pick up this item. While picked up, use the arrow keys to move it, space or enter to drop it, or escape to cancel.',
          )
        : null,
      sortable
        ? createElement(
            'span',
            { key: '__mk_live', id: liveRegionId, role: 'status', 'aria-live': 'polite', style: visuallyHidden },
            liveMessage,
          )
        : null,
    ],
  )
}
