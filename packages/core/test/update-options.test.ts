import { describe, expect, it } from 'vitest'
import { createMasonryEngine } from '../src/masonry-engine'

function stubRect(el: HTMLElement, width: number, height: number) {
  el.getBoundingClientRect = () => ({
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    width,
    height,
    x: 0,
    y: 0,
    toJSON() {},
  })
}

function makeEl(width: number, height: number): HTMLElement {
  const el = document.createElement('div')
  stubRect(el, width, height)
  return el
}

describe('updateOptions', () => {
  it('repacks with the new column count without dropping cached measurements', () => {
    const container = makeEl(500, 0)
    document.body.appendChild(container)
    const a = makeEl(0, 80)
    const b = makeEl(0, 40)
    container.append(a, b)

    const engine = createMasonryEngine(container, { columns: 1, gap: 0, minLaneSize: 200 })
    engine.setItems([
      { id: 'a', el: a },
      { id: 'b', el: b },
    ])
    expect(engine.getLayout().find((item) => item.id === 'b')).toMatchObject({ x: 0, y: 80 })

    engine.updateOptions({ columns: 2, gap: 0, minLaneSize: 200 })
    expect(engine.getLayout().find((item) => item.id === 'a')).toMatchObject({ x: 0, y: 0, width: 250 })
    expect(engine.getLayout().find((item) => item.id === 'b')).toMatchObject({ x: 250, y: 0, width: 250 })

    engine.destroy()
  })
})
