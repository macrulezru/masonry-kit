export interface MasonryItemDescriptor {
  id: string
  el?: HTMLElement | (() => HTMLElement | null)
  colSpan?: number
  rowSpan?: number
  aspectRatio?: number
  estimatedSize?: number
  /** Extra main-axis pixels added on top of an `aspectRatio` estimate (card chrome such as a header). */
  chromeMainSize?: number
  order?: number
}

export type LaneBreakpoints = { default: number; [maxCrossSize: number]: number }

export type LaneSpec = number | 'auto' | LaneBreakpoints

export interface MasonryOptions {
  direction?: 'vertical' | 'horizontal'
  columns?: LaneSpec
  rows?: LaneSpec
  minLaneSize?: number
  gap?: number | { main?: number; cross?: number }
  placement?: 'balanced' | 'ordered'
  virtualize?: boolean | 'auto' | { overscan?: number; threshold?: number }
  scrollContainer?: HTMLElement | 'self' | 'window'
  estimateSize?: (item: MasonryItemDescriptor, crossSize: number) => number | undefined
  /** Extra main-axis pixels added to every `aspectRatio` estimate. Per-item
   *  `chromeMainSize` wins when both are set. */
  chromeMainSize?: number
  /** Keep off-screen virtualized slots mounted (hidden) instead of unmounting
   *  them. Default true while virtualize is active. Adapters honor this;
   *  the engine itself only measures the live window. */
  recycle?: boolean
  /** FLIP reflow and enter/leave fades. Default true. The opening pack (and the
   *  measure pass right after) always snaps so the grid does not run into place. */
  animate?: boolean
  transitionDuration?: number
  transitionEasing?: string
  ssrColumns?: number
  /** Known container cross-size for SSR/pre-measure packing. When set, adapters
   *  can place items with the same skyline estimate the engine will confirm. */
  ssrCrossSize?: number
}

export interface MasonryItemLayout {
  id: string
  x: number
  y: number
  width: number
  height: number
}

export interface MasonryEngineEventMap {
  layout: { items: MasonryItemLayout[]; visibleIds: string[] }
}
