import { estimateItemMainSize } from './estimate-layout'
import { resolveLaneCount, resolveLaneSize } from './lanes'
import { packLanes, type PackInput } from './packing'
import { createResizeWatcher, type RelayoutReason } from './resize-watcher'
import type { MasonryEngineEventMap, MasonryItemDescriptor, MasonryItemLayout, MasonryOptions } from './types'
import { isVirtualizeActive, resolveVirtualizeOverscan } from './virtualize'

export interface MasonryEngine {
  setItems(items: MasonryItemDescriptor[]): void
  updateItem(id: string, patch: Partial<Omit<MasonryItemDescriptor, 'id'>>): void
  addItem(item: MasonryItemDescriptor, index?: number): void
  removeItem(id: string): void
  updateOptions(next: MasonryOptions): void
  relayout(): void
  getLayout(): MasonryItemLayout[]
  getVisibleIds(): string[]
  setDragging(id: string | null): void
  setFocused(id: string | null): void
  on<E extends keyof MasonryEngineEventMap>(event: E, handler: (payload: MasonryEngineEventMap[E]) => void): () => void
  destroy(): void
}

const DEFAULT_MIN_LANE_SIZE = 240
const DEFAULT_GAP = 16
const DEFAULT_TRANSITION_DURATION = 250
const DEFAULT_TRANSITION_EASING = 'cubic-bezier(0.2, 0, 0, 1)'

interface ResolvedOptions {
  direction: 'vertical' | 'horizontal'
  minLaneSize: number
  placement: 'balanced' | 'ordered'
  gapMain: number
  gapCross: number
  laneSpec: NonNullable<MasonryOptions['columns']>
  virtualize: MasonryOptions['virtualize']
  overscan: number
  scrollContainer: HTMLElement | 'self' | 'window' | undefined
  estimateSize: MasonryOptions['estimateSize']
  chromeMainSize: number | undefined
  animate: boolean
  transitionDuration: number
  transitionEasing: string
  transitionValue: string
}

function resolveOptions(options: MasonryOptions): ResolvedOptions {
  const direction = options.direction ?? 'vertical'
  const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const animate = (options.animate ?? true) && !reducedMotion
  const transitionDuration = options.transitionDuration ?? DEFAULT_TRANSITION_DURATION
  const transitionEasing = options.transitionEasing ?? DEFAULT_TRANSITION_EASING
  return {
    direction,
    minLaneSize: options.minLaneSize ?? DEFAULT_MIN_LANE_SIZE,
    placement: options.placement ?? 'balanced',
    gapMain: typeof options.gap === 'number' ? options.gap : (options.gap?.main ?? DEFAULT_GAP),
    gapCross: typeof options.gap === 'number' ? options.gap : (options.gap?.cross ?? DEFAULT_GAP),
    laneSpec: direction === 'horizontal' ? (options.rows ?? 'auto') : (options.columns ?? 'auto'),
    virtualize: options.virtualize,
    overscan: resolveVirtualizeOverscan(options.virtualize),
    scrollContainer: options.scrollContainer,
    estimateSize: options.estimateSize,
    chromeMainSize: options.chromeMainSize,
    animate,
    transitionDuration,
    transitionEasing,
    transitionValue: `transform ${transitionDuration}ms ${transitionEasing}, opacity ${transitionDuration}ms ${transitionEasing}`,
  }
}

function resolveElement(item: MasonryItemDescriptor): HTMLElement | null {
  if (typeof item.el === 'function') return item.el()
  return item.el ?? null
}

function collectImages(el: HTMLElement): HTMLImageElement[] {
  return el instanceof HTMLImageElement ? [el] : Array.from(el.querySelectorAll('img'))
}

function readCrossSize(container: HTMLElement, direction: 'vertical' | 'horizontal'): number {
  const rect = container.getBoundingClientRect()
  if (direction === 'vertical') return rect.width || container.clientWidth
  return rect.height || container.clientHeight
}

function readMainSize(el: HTMLElement, direction: 'vertical' | 'horizontal'): number {
  const offset = direction === 'vertical' ? el.offsetHeight : el.offsetWidth
  if (offset > 0) return offset
  const rect = el.getBoundingClientRect()
  return direction === 'vertical' ? rect.height : rect.width
}

function setStyle(el: HTMLElement, prop: 'position' | 'top' | 'left' | 'width' | 'height' | 'contain', value: string) {
  if (el.style[prop] !== value) el.style[prop] = value
}

function isOverflowScrollable(value: string): boolean {
  return value === 'auto' || value === 'scroll' || value === 'overlay'
}

/** Nearest ancestor that actually scrolls on the grid's main axis. Stops at
 *  `<body>`/`<html>` so a window-scrolled page keeps listening on `window`. */
function findOverflowScrollParent(start: HTMLElement, direction: 'vertical' | 'horizontal'): HTMLElement | null {
  let node = start.parentElement
  while (node && node !== document.body && node !== document.documentElement) {
    const style = getComputedStyle(node)
    const overflow = direction === 'vertical' ? style.overflowY || style.overflow : style.overflowX || style.overflow
    if (isOverflowScrollable(overflow)) return node
    node = node.parentElement
  }
  return null
}

function descriptorsEqual(a: MasonryItemDescriptor, b: MasonryItemDescriptor): boolean {
  return (
    a.id === b.id &&
    resolveElement(a) === resolveElement(b) &&
    a.colSpan === b.colSpan &&
    a.rowSpan === b.rowSpan &&
    a.aspectRatio === b.aspectRatio &&
    a.estimatedSize === b.estimatedSize &&
    a.chromeMainSize === b.chromeMainSize &&
    a.order === b.order
  )
}

export function createMasonryEngine(container: HTMLElement, options: MasonryOptions = {}): MasonryEngine {
  let config = resolveOptions(options)
  let motionReady = false
  let motionArmed = false
  let destroyed = false
  let layoutDirty = true

  function armMotion() {
    if (!config.animate || motionArmed || destroyed) return
    motionArmed = true
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!destroyed) motionReady = true
      })
    })
  }

  let horizontalSpacer: HTMLElement | null = null
  let scrollTarget: HTMLElement | Window | null = null

  function applyContainerChrome() {
    container.style.position = 'relative'
    if (config.animate) {
      container.style.setProperty('--mk-transition-duration', `${config.transitionDuration}ms`)
      container.style.setProperty('--mk-transition-easing', config.transitionEasing)
    } else {
      container.style.removeProperty('--mk-transition-duration')
      container.style.removeProperty('--mk-transition-easing')
    }

    if (config.direction === 'horizontal') {
      container.style.overflowX = 'auto'
      container.style.overflowY = 'hidden'
      if (!horizontalSpacer) {
        horizontalSpacer = document.createElement('div')
        horizontalSpacer.setAttribute('aria-hidden', 'true')
        horizontalSpacer.style.position = 'absolute'
        horizontalSpacer.style.top = '0'
        horizontalSpacer.style.left = '0'
        horizontalSpacer.style.width = '1px'
        horizontalSpacer.style.height = '1px'
        horizontalSpacer.style.visibility = 'hidden'
        horizontalSpacer.style.pointerEvents = 'none'
        container.appendChild(horizontalSpacer)
      }
    } else {
      container.style.overflowX = 'clip'
      if (container.style.overflowY === 'hidden') container.style.overflowY = ''
      horizontalSpacer?.remove()
      horizontalSpacer = null
    }
  }

  const items = new Map<string, MasonryItemDescriptor>()
  let order: string[] = []
  let lastLayout: MasonryItemLayout[] = []
  let lastLayoutById = new Map<string, MasonryItemLayout>()
  let lastVisibleIds: string[] = []
  const measuredMainSize = new Map<string, number>()
  const observerMainSize = new Map<HTMLElement, number>()
  const imageScan = new WeakMap<HTMLElement, { pending: Set<HTMLImageElement> }>()
  const positionedIds = new Set<string>()
  let warnedMissingEstimate = false
  let draggingId: string | null = null
  let focusedId: string | null = null
  let packOrderCache: string[] | null = null
  let lastCrossSize = -1
  let lastLaneCount = -1
  let lastLaneSize = -1
  let lastGapMain = -1
  let lastGapCross = -1
  let lastPlacement: ResolvedOptions['placement'] | '' = ''
  let lastPackIds: string[] = []
  const lastMainSizes = new Map<string, number>()

  const listeners = new Map<keyof MasonryEngineEventMap, Set<(payload: unknown) => void>>()
  function emit<E extends keyof MasonryEngineEventMap>(event: E, payload: MasonryEngineEventMap[E]) {
    for (const handler of listeners.get(event) ?? []) handler(payload)
  }

  function onResizeFlush(reason: RelayoutReason, entries: ResizeObserverEntry[]) {
    if (destroyed) return
    if (reason === 'scroll' && !layoutDirty) {
      updateVisibleIds()
      return
    }
    for (const entry of entries) {
      const el = entry.target
      if (!(el instanceof HTMLElement) || el === container) continue
      const box = entry.borderBoxSize?.[0]
      if (!box) continue
      const main = config.direction === 'vertical' ? box.blockSize : box.inlineSize
      if (main > 0) observerMainSize.set(el, main)
    }
    relayout()
  }

  const watcher = createResizeWatcher(onResizeFlush)

  function onScroll() {
    watcher.scheduleNow('scroll')
  }

  function virtualizeOn(): boolean {
    return isVirtualizeActive(config.virtualize, order.length)
  }

  function resolvedScrollRoot(): HTMLElement | Window | 'self' {
    if (config.scrollContainer === 'self') return 'self'
    if (config.scrollContainer === 'window') return window
    if (config.scrollContainer) return config.scrollContainer
    if (config.direction === 'horizontal') return 'self'
    return findOverflowScrollParent(container, config.direction) ?? window
  }

  function resolveScrollTarget(): HTMLElement | Window | null {
    if (!virtualizeOn()) return null
    const root = resolvedScrollRoot()
    return root === 'self' ? container : root
  }

  function bindScroll() {
    const next = resolveScrollTarget()
    if (next === scrollTarget) return
    scrollTarget?.removeEventListener('scroll', onScroll)
    scrollTarget = next
    scrollTarget?.addEventListener('scroll', onScroll, { passive: true })
  }

  function packOrder(): string[] {
    if (packOrderCache) return packOrderCache
    const needsSort = order.some((id) => items.get(id)?.order !== undefined)
    packOrderCache = needsSort
      ? order
          .map((id, index) => ({ id, key: items.get(id)?.order ?? index }))
          .sort((a, b) => a.key - b.key)
          .map((entry) => entry.id)
      : order.slice()
    return packOrderCache
  }

  function invalidatePackOrder() {
    packOrderCache = null
  }

  function idsToObserve(): Set<string> {
    const ids = new Set<string>()
    if (!virtualizeOn()) {
      for (const id of order) ids.add(id)
      return ids
    }
    if (lastLayout.length === 0) {
      for (const id of order) {
        if (resolveElement(items.get(id)!)) ids.add(id)
      }
    } else {
      for (const id of lastVisibleIds) ids.add(id)
    }
    if (focusedId) ids.add(focusedId)
    if (draggingId) ids.add(draggingId)
    return ids
  }

  function syncObservedElements() {
    const live = new Set<HTMLElement>()
    live.add(container)
    for (const id of idsToObserve()) {
      const item = items.get(id)
      if (!item) continue
      const el = resolveElement(item)
      if (el) live.add(el)
    }
    for (const el of observedEls) {
      if (!live.has(el)) {
        watcher.unobserve(el)
        observerMainSize.delete(el)
      }
    }
    for (const el of live) watcher.observe(el)
    observedEls = live
  }

  let observedEls = new Set<HTMLElement>([container])

  function applyLeaveStyling(id: string) {
    if (!config.animate) return
    const item = items.get(id)
    const el = item ? resolveElement(item) : null
    if (!el) return
    el.classList.add('mk-item-leave')
    el.style.transition = config.transitionValue
    el.style.opacity = '0'
  }

  function clearAnimationState(el: HTMLElement) {
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target !== el) return
      el.style.willChange = 'auto'
      el.classList.remove('mk-item-moving')
      el.removeEventListener('transitionend', onTransitionEnd)
    }
    el.style.willChange = 'transform'
    el.addEventListener('transitionend', onTransitionEnd)
  }

  function applyPosition(el: HTMLElement, id: string, x: number, y: number): boolean {
    const transform = `translate(${x}px, ${y}px)`
    const isFirstPosition = el.style.transform === ''
    const recycled = positionedIds.has(id)
    const motion = config.animate && motionReady

    if (isFirstPosition) {
      el.style.transform = transform
      positionedIds.add(id)
      if (!motion || recycled) {
        if (config.animate) {
          el.style.transition = 'none'
          el.style.opacity = '1'
        }
        return false
      }
      el.style.transition = 'none'
      el.style.opacity = '0'
      el.classList.add('mk-item-enter')
      return true
    }

    positionedIds.add(id)
    if (el.style.transform === transform) return false
    if (motion) {
      el.style.transition = config.transitionValue
      el.classList.add('mk-item-moving')
      clearAnimationState(el)
    } else if (config.animate) {
      el.style.transition = 'none'
    }
    el.style.transform = transform
    return false
  }

  function resolveVisibleRange(): [number, number] {
    const root = resolvedScrollRoot()
    if (root === 'self') {
      const scrollOffset = config.direction === 'vertical' ? container.scrollTop : container.scrollLeft
      const viewportSize = config.direction === 'vertical' ? container.clientHeight : container.clientWidth
      return [scrollOffset - config.overscan, scrollOffset + viewportSize + config.overscan]
    }

    const containerRect = container.getBoundingClientRect()
    const containerMainStart = config.direction === 'vertical' ? containerRect.top : containerRect.left

    let viewportStart: number
    let viewportSize: number
    if (!(root instanceof HTMLElement)) {
      viewportStart = 0
      viewportSize = config.direction === 'vertical' ? window.innerHeight : window.innerWidth
    } else {
      const scrollRect = root.getBoundingClientRect()
      viewportStart = config.direction === 'vertical' ? scrollRect.top : scrollRect.left
      viewportSize = config.direction === 'vertical' ? root.clientHeight : root.clientWidth
    }

    return [
      viewportStart - containerMainStart - config.overscan,
      viewportStart + viewportSize - containerMainStart + config.overscan,
    ]
  }

  function sameIds(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false
    const set = new Set(a)
    for (const id of b) if (!set.has(id)) return false
    return true
  }

  function rectInVisibleRange(rect: MasonryItemLayout, visibleRange: [number, number]): boolean {
    const mainPos = config.direction === 'vertical' ? rect.y : rect.x
    const mainSize = config.direction === 'vertical' ? rect.height : rect.width
    return mainPos + mainSize >= visibleRange[0] && mainPos <= visibleRange[1]
  }

  function collectVisibleIds(layout: MasonryItemLayout[]): string[] {
    if (!virtualizeOn()) return layout.map((item) => item.id)
    const visibleRange = resolveVisibleRange()
    const visibleIds: string[] = []
    for (const rect of layout) {
      if (rectInVisibleRange(rect, visibleRange)) visibleIds.push(rect.id)
    }
    return visibleIds
  }

  function itemIsLive(id: string): boolean {
    if (!virtualizeOn()) return true
    if (id === draggingId || id === focusedId) return true
    if (lastLayout.length === 0) return true
    const rect = lastLayoutById.get(id)
    if (!rect) return true
    return rectInVisibleRange(rect, resolveVisibleRange())
  }

  function rememberLayout(layout: MasonryItemLayout[]) {
    lastLayout = layout
    lastLayoutById = new Map(layout.map((rect) => [rect.id, rect]))
  }

  function updateVisibleIds() {
    if (destroyed) return
    const visibleIds = collectVisibleIds(lastLayout)
    if (sameIds(visibleIds, lastVisibleIds)) return
    lastVisibleIds = visibleIds
    syncObservedElements()
    emit('layout', { items: lastLayout, visibleIds })
  }

  function imagesReady(el: HTMLElement): boolean {
    let state = imageScan.get(el)
    if (!state) {
      state = { pending: new Set() }
      imageScan.set(el, state)
      for (const img of collectImages(el)) {
        if (img.complete || img.hasAttribute('data-mk-ignore')) continue
        state.pending.add(img)
        const onDone = () => {
          state!.pending.delete(img)
          if (!destroyed) watcher.scheduleNow('full')
        }
        img.addEventListener('load', onDone, { once: true })
        img.addEventListener('error', onDone, { once: true })
      }
    } else {
      for (const img of [...state.pending]) {
        if (img.complete || img.hasAttribute('data-mk-ignore')) state.pending.delete(img)
      }
    }
    return state.pending.size === 0
  }

  function resolveEstimatedMainSize(item: MasonryItemDescriptor, crossSize: number): number {
    const estimated = estimateItemMainSize(
      item,
      crossSize,
      config.direction,
      config.chromeMainSize,
      config.estimateSize,
    )
    if (estimated !== undefined) return estimated
    if (virtualizeOn() && !warnedMissingEstimate) {
      warnedMissingEstimate = true
      console.warn(
        '[masonry-kit] `virtualize` is on but an item has no `estimatedSize`, no `aspectRatio`, and `estimateSize` returned nothing — falling back to a guessed size. Set one of these for accurate initial positions.',
      )
    }
    const measured = [...measuredMainSize.values()]
    return measured.length > 0 ? measured.reduce((sum, value) => sum + value, 0) / measured.length : crossSize
  }

  function readMeasuredMainSize(el: HTMLElement): number {
    const observed = observerMainSize.get(el)
    if (observed && observed > 0) return observed
    return readMainSize(el, config.direction)
  }

  function sizesMatchPrevious(crossSize: number, lanes: number, mainSizes: Map<string, number>): boolean {
    if (crossSize !== lastCrossSize || lanes !== lastLaneCount) return false
    if (mainSizes.size !== lastMainSizes.size) return false
    for (const [id, size] of mainSizes) {
      if (lastMainSizes.get(id) !== size) return false
    }
    return true
  }

  function packOrderUnchanged(ids: string[]): boolean {
    if (ids.length !== lastPackIds.length) return false
    return ids.every((id, index) => id === lastPackIds[index])
  }

  function rememberSizes(
    crossSize: number,
    lanes: number,
    laneSize: number,
    ids: string[],
    mainSizes: Map<string, number>,
  ) {
    lastCrossSize = crossSize
    lastLaneCount = lanes
    lastLaneSize = laneSize
    lastGapMain = config.gapMain
    lastGapCross = config.gapCross
    lastPlacement = config.placement
    lastPackIds = ids.slice()
    lastMainSizes.clear()
    for (const [id, size] of mainSizes) lastMainSizes.set(id, size)
  }

  function relayout() {
    if (destroyed) return
    bindScroll()

    const crossContainerSize = readCrossSize(container, config.direction)
    const lanes = resolveLaneCount(config.laneSpec, crossContainerSize, config.minLaneSize, config.gapCross)
    const laneSize = resolveLaneSize(crossContainerSize, lanes, config.gapCross)

    const ids = packOrder().filter((id) => id !== draggingId)
    const elements = new Map<string, HTMLElement>()
    const spans = new Map<string, number>()
    const crossSizes = new Map<string, number>()

    for (const id of ids) {
      const item = items.get(id)!
      const rawSpan = config.direction === 'vertical' ? (item.colSpan ?? 1) : (item.rowSpan ?? 1)
      const span = Math.min(Math.max(1, Math.floor(rawSpan) || 1), lanes)
      spans.set(id, span)
      const crossSize = span * laneSize + (span - 1) * config.gapCross
      crossSizes.set(id, crossSize)

      const el = resolveElement(item)
      if (!el) continue
      elements.set(id, el)

      setStyle(el, 'position', 'absolute')
      setStyle(el, 'top', '0')
      setStyle(el, 'left', '0')
      setStyle(el, 'contain', 'layout style')
      if (config.direction === 'vertical') setStyle(el, 'width', `${crossSize}px`)
      else setStyle(el, 'height', `${crossSize}px`)
    }

    const mainSizes = new Map<string, number>()
    const packInputs: PackInput[] = []
    for (const id of ids) {
      const item = items.get(id)!
      const crossSize = crossSizes.get(id)!
      const el = elements.get(id)

      let mainSize: number | undefined
      if (el && itemIsLive(id) && imagesReady(el)) {
        const measured = readMeasuredMainSize(el)
        if (measured > 0) {
          mainSize = measured
          measuredMainSize.set(id, measured)
        }
      }
      if (mainSize === undefined) mainSize = measuredMainSize.get(id)
      if (mainSize === undefined) mainSize = resolveEstimatedMainSize(item, crossSize)

      mainSizes.set(id, mainSize)
      packInputs.push({ id, span: spans.get(id)!, mainSize })
    }

    const reusePack =
      sizesMatchPrevious(crossContainerSize, lanes, mainSizes) &&
      packOrderUnchanged(ids) &&
      lastLaneSize === laneSize &&
      lastGapMain === config.gapMain &&
      lastGapCross === config.gapCross &&
      lastPlacement === config.placement &&
      lastLayout.length === ids.length &&
      lastLayout.every((rect) => mainSizes.has(rect.id))
    const packed = reusePack
      ? {
          items: [] as ReturnType<typeof packLanes>['items'],
          totalMainSize:
            config.direction === 'vertical'
              ? Math.max(0, ...lastLayout.map((rect) => rect.y + rect.height))
              : Math.max(0, ...lastLayout.map((rect) => rect.x + rect.width)),
        }
      : packLanes(packInputs, lanes, config.gapMain, config.placement)

    const layout: MasonryItemLayout[] = []
    const entering: HTMLElement[] = []
    if (reusePack) {
      for (const rect of lastLayout) {
        const el = elements.get(rect.id)
        if (el && applyPosition(el, rect.id, rect.x, rect.y)) entering.push(el)
        layout.push(rect)
      }
    } else {
      for (const rect of packed.items) {
        const crossSize = crossSizes.get(rect.id)!
        const mainSize = mainSizes.get(rect.id)!
        const resolvedCrossPos = rect.laneIndex * (laneSize + config.gapCross)

        const x = config.direction === 'vertical' ? resolvedCrossPos : rect.mainPos
        const y = config.direction === 'vertical' ? rect.mainPos : resolvedCrossPos
        const width = config.direction === 'vertical' ? crossSize : mainSize
        const height = config.direction === 'vertical' ? mainSize : crossSize

        const el = elements.get(rect.id)
        if (el && applyPosition(el, rect.id, x, y)) entering.push(el)

        layout.push({ id: rect.id, x, y, width, height })
      }
    }

    const visibleIds = collectVisibleIds(layout)
    const totalMainSize = packed.totalMainSize

    if (config.direction === 'vertical') {
      const height = `${totalMainSize}px`
      if (container.style.height !== height) container.style.height = height
    } else if (horizontalSpacer) {
      const transform = `translate(${totalMainSize}px, 0)`
      if (horizontalSpacer.style.transform !== transform) horizontalSpacer.style.transform = transform
    }

    if (entering.length > 0) {
      void entering[0]!.offsetHeight
      for (const el of entering) {
        el.style.transition = config.transitionValue
        el.style.opacity = '1'
        clearAnimationState(el)
      }
    }

    rememberLayout(layout)
    rememberSizes(crossContainerSize, lanes, laneSize, ids, mainSizes)
    lastVisibleIds = visibleIds
    layoutDirty = false
    syncObservedElements()
    armMotion()
    emit('layout', { items: layout, visibleIds })
  }

  function itemsUnchanged(next: MasonryItemDescriptor[]): boolean {
    if (next.length !== order.length) return false
    for (let i = 0; i < next.length; i++) {
      const incoming = next[i]!
      if (incoming.id !== order[i]) return false
      const previous = items.get(incoming.id)
      if (!previous || !descriptorsEqual(previous, incoming)) return false
    }
    return true
  }

  function setItemList(next: MasonryItemDescriptor[]) {
    const nextIds = new Set(next.map((item) => item.id))
    for (const id of order) {
      if (nextIds.has(id)) continue
      applyLeaveStyling(id)
      measuredMainSize.delete(id)
      positionedIds.delete(id)
    }
    items.clear()
    order = next.map((item) => item.id)
    for (const item of next) items.set(item.id, item)
    invalidatePackOrder()
    layoutDirty = true
    syncObservedElements()
    bindScroll()
  }

  applyContainerChrome()
  watcher.observe(container)
  bindScroll()

  return {
    setItems(next) {
      if (itemsUnchanged(next)) return
      setItemList(next)
      relayout()
    },
    updateItem(id, patch) {
      const existing = items.get(id)
      if (!existing) return
      items.set(id, { ...existing, ...patch })
      invalidatePackOrder()
      layoutDirty = true
      syncObservedElements()
      relayout()
    },
    addItem(item, index) {
      items.set(item.id, item)
      if (index === undefined || index >= order.length) order.push(item.id)
      else order.splice(index, 0, item.id)
      invalidatePackOrder()
      layoutDirty = true
      syncObservedElements()
      bindScroll()
      relayout()
    },
    removeItem(id) {
      applyLeaveStyling(id)
      items.delete(id)
      order = order.filter((existing) => existing !== id)
      measuredMainSize.delete(id)
      positionedIds.delete(id)
      invalidatePackOrder()
      layoutDirty = true
      syncObservedElements()
      bindScroll()
      relayout()
    },
    updateOptions(next) {
      config = resolveOptions(next)
      applyContainerChrome()
      layoutDirty = true
      bindScroll()
      relayout()
    },
    relayout,
    getLayout() {
      return [...lastLayout]
    },
    getVisibleIds() {
      return [...lastVisibleIds]
    },
    setDragging(id) {
      if (draggingId === id) return
      draggingId = id
      layoutDirty = true
      relayout()
    },
    setFocused(id) {
      if (focusedId === id) return
      focusedId = id
      syncObservedElements()
    },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      const set = listeners.get(event)!
      set.add(handler as (payload: unknown) => void)
      return () => set.delete(handler as (payload: unknown) => void)
    },
    destroy() {
      destroyed = true
      watcher.destroy()
      scrollTarget?.removeEventListener('scroll', onScroll)
      horizontalSpacer?.remove()
      items.clear()
      order = []
      lastLayout = []
      lastLayoutById = new Map()
      lastVisibleIds = []
      measuredMainSize.clear()
      observerMainSize.clear()
      positionedIds.clear()
      lastMainSizes.clear()
      lastPackIds = []
      draggingId = null
      focusedId = null
      listeners.clear()
    },
  }
}
