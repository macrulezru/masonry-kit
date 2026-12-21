export type RelayoutReason = 'full' | 'scroll'

export function createResizeWatcher(
  onFlush: (reason: RelayoutReason, entries: ResizeObserverEntry[]) => void,
) {
  const observed = new Set<HTMLElement>()
  let scheduled = false
  let reason: RelayoutReason = 'full'
  let pendingEntries: ResizeObserverEntry[] = []

  function schedule(nextReason: RelayoutReason, entries?: readonly ResizeObserverEntry[]) {
    if (nextReason === 'full') reason = 'full'
    else if (!scheduled) reason = 'scroll'
    if (entries) pendingEntries.push(...entries)
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      const flushReason = reason
      const flushEntries = pendingEntries
      reason = 'full'
      pendingEntries = []
      onFlush(flushReason, flushEntries)
    })
  }

  const observer =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver((entries) => {
          schedule('full', entries)
        })

  return {
    observe(el: HTMLElement) {
      if (observed.has(el)) return
      observed.add(el)
      observer?.observe(el)
    },
    unobserve(el: HTMLElement) {
      if (!observed.has(el)) return
      observed.delete(el)
      observer?.unobserve(el)
    },
    unobserveAll() {
      for (const el of observed) observer?.unobserve(el)
      observed.clear()
    },
    scheduleNow(nextReason: RelayoutReason = 'full') {
      schedule(nextReason)
    },
    destroy() {
      observer?.disconnect()
      observed.clear()
      pendingEntries = []
    },
  }
}
