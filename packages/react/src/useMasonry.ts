import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  createMasonryEngine,
  optionsEqual,
  type MasonryEngine,
  type MasonryItemDescriptor,
  type MasonryOptions,
} from '@macrulez/masonry-kit-core'

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export interface UseMasonryItem extends Omit<MasonryItemDescriptor, 'el'> {
  el: HTMLElement | null | undefined
}

export interface UseMasonryOptions extends MasonryOptions {
  items?: UseMasonryItem[]
}

export interface UseMasonryReturn {
  engine: MasonryEngine | null
}

function splitOptions(options: UseMasonryOptions): { engineOptions: MasonryOptions; items: UseMasonryItem[] | undefined } {
  const { items, ...engineOptions } = options
  return { engineOptions, items }
}

export function useMasonry(container: HTMLElement | null, options: UseMasonryOptions = {}): UseMasonryReturn {
  const [engine, setEngine] = useState<MasonryEngine | null>(null)
  const { engineOptions, items } = splitOptions(options)
  const stableOptionsRef = useRef(engineOptions)
  if (!optionsEqual(stableOptionsRef.current, engineOptions)) stableOptionsRef.current = engineOptions
  const stableOptions = stableOptionsRef.current

  useIsomorphicLayoutEffect(() => {
    if (!container || typeof window === 'undefined') return
    const created = createMasonryEngine(container, stableOptions)
    setEngine(created)
    return () => {
      created.destroy()
      setEngine(null)
    }
  }, [container])

  useIsomorphicLayoutEffect(() => {
    engine?.updateOptions?.(stableOptions)
  }, [engine, stableOptions])

  useIsomorphicLayoutEffect(() => {
    if (!engine || !items) return
    const descriptors: MasonryItemDescriptor[] = items.filter(
      (item): item is UseMasonryItem & { el: HTMLElement } => Boolean(item.el),
    )
    engine.setItems(descriptors)
  }, [engine, items])

  return { engine }
}
