import { resolveLaneCount, resolveLaneSize, resolveSsrColumns } from './lanes'
import { packLanes, type PackInput } from './packing'
import type { MasonryItemDescriptor, MasonryItemLayout, MasonryOptions } from './types'

const DEFAULT_MIN_LANE_SIZE = 240
const DEFAULT_GAP = 16

export function computeEstimatedLayout(
  items: readonly MasonryItemDescriptor[],
  options: MasonryOptions,
  crossContainerSize: number,
): { items: MasonryItemLayout[]; totalMainSize: number } {
  const direction = options.direction ?? 'vertical'
  const minLaneSize = options.minLaneSize ?? DEFAULT_MIN_LANE_SIZE
  const placement = options.placement ?? 'balanced'
  const gapMain = typeof options.gap === 'number' ? options.gap : (options.gap?.main ?? DEFAULT_GAP)
  const gapCross = typeof options.gap === 'number' ? options.gap : (options.gap?.cross ?? DEFAULT_GAP)
  const laneSpec = direction === 'horizontal' ? (options.rows ?? 'auto') : (options.columns ?? 'auto')
  const lanes =
    crossContainerSize > 0
      ? resolveLaneCount(laneSpec, crossContainerSize, minLaneSize, gapCross)
      : resolveSsrColumns(laneSpec, options.ssrColumns)
  const laneSize = resolveLaneSize(Math.max(crossContainerSize, lanes), lanes, gapCross)

  const ordered = items
    .map((item, index) => ({ item, key: item.order ?? index }))
    .sort((a, b) => a.key - b.key)
    .map((entry) => entry.item)

  const packInputs: PackInput[] = []
  const crossSizes = new Map<string, number>()
  const mainSizes = new Map<string, number>()

  for (const item of ordered) {
    const rawSpan = direction === 'vertical' ? (item.colSpan ?? 1) : (item.rowSpan ?? 1)
    const span = Math.min(Math.max(1, Math.floor(rawSpan) || 1), lanes)
    const crossSize = span * laneSize + (span - 1) * gapCross
    crossSizes.set(item.id, crossSize)

    let mainSize = item.estimatedSize
    if (mainSize === undefined && item.aspectRatio) {
      mainSize = direction === 'vertical' ? crossSize / item.aspectRatio : crossSize * item.aspectRatio
    }
    if (mainSize === undefined && options.estimateSize) mainSize = options.estimateSize(item)
    if (mainSize === undefined) mainSize = crossSize

    mainSizes.set(item.id, mainSize)
    packInputs.push({ id: item.id, span, mainSize })
  }

  const packed = packLanes(packInputs, lanes, gapMain, placement)
  const layout: MasonryItemLayout[] = packed.items.map((rect) => {
    const crossSize = crossSizes.get(rect.id)!
    const mainSize = mainSizes.get(rect.id)!
    const crossPos = rect.laneIndex * (laneSize + gapCross)
    return {
      id: rect.id,
      x: direction === 'vertical' ? crossPos : rect.mainPos,
      y: direction === 'vertical' ? rect.mainPos : crossPos,
      width: direction === 'vertical' ? crossSize : mainSize,
      height: direction === 'vertical' ? mainSize : crossSize,
    }
  })

  return { items: layout, totalMainSize: packed.totalMainSize }
}
