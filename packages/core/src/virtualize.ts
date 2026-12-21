import type { MasonryOptions } from './types'

export const DEFAULT_VIRTUALIZE_OVERSCAN = 600
export const DEFAULT_AUTO_VIRTUALIZE_THRESHOLD = 40
export const INITIAL_VIRTUALIZE_ROWS = 8

export function resolveVirtualizeOverscan(virtualize: MasonryOptions['virtualize']): number {
  if (virtualize && typeof virtualize === 'object' && virtualize.overscan !== undefined) {
    return virtualize.overscan
  }
  return DEFAULT_VIRTUALIZE_OVERSCAN
}

export function resolveVirtualizeThreshold(virtualize: MasonryOptions['virtualize']): number {
  if (virtualize && typeof virtualize === 'object' && virtualize.threshold !== undefined) {
    return Math.max(1, Math.floor(virtualize.threshold))
  }
  return DEFAULT_AUTO_VIRTUALIZE_THRESHOLD
}

export function isVirtualizeActive(virtualize: MasonryOptions['virtualize'], itemCount: number): boolean {
  if (virtualize === true) return true
  if (virtualize === 'auto') return itemCount >= resolveVirtualizeThreshold(virtualize)
  if (virtualize && typeof virtualize === 'object') {
    if (virtualize.threshold !== undefined) return itemCount >= resolveVirtualizeThreshold(virtualize)
    return true
  }
  return false
}

export function initialVirtualizeCount(itemCount: number, columns: number): number {
  return Math.min(itemCount, Math.max(1, columns) * INITIAL_VIRTUALIZE_ROWS)
}
