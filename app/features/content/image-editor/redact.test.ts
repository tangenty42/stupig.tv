import type { RedactionStroke } from './redact'
import { describe, expect, it } from 'vitest'
import { paint_redaction_stroke } from './redact'

/** Records the drawing calls; the module only touches these members of a 2D context. */
function fake_context() {
  const calls: string[] = []
  const context = {
    fillStyle: '',
    strokeStyle: '',
    lineCap: '',
    lineJoin: '',
    lineWidth: 0,
    save() {
      calls.push('save')
    },
    restore() {
      calls.push('restore')
    },
    beginPath() {
      calls.push('beginPath')
    },
    moveTo(x: number, y: number) {
      calls.push(`moveTo ${x} ${y}`)
    },
    lineTo(x: number, y: number) {
      calls.push(`lineTo ${x} ${y}`)
    },
    arc(x: number, y: number, radius: number) {
      calls.push(`arc ${x} ${y} ${radius}`)
    },
    fill() {
      calls.push(`fill ${String(this.fillStyle)}`)
    },
    stroke() {
      calls.push(`stroke ${String(this.lineWidth)}`)
    },
  }
  return { calls, context: context as unknown as CanvasRenderingContext2D }
}

it('erases ink for taps and drags and switches back to opaque painting', () => {
  const { context } = fake_context()
  paint_redaction_stroke(context, { width: 8, erase: true, points: [{ x: 2, y: 3 }] }, 0)
  expect(context.globalCompositeOperation).toBe('destination-out')
  paint_redaction_stroke(context, { width: 8, erase: true, points: [{ x: 2, y: 3 }, { x: 8, y: 9 }] }, 0)
  expect(context.globalCompositeOperation).toBe('destination-out')
  paint_redaction_stroke(context, { width: 8, points: [{ x: 2, y: 3 }] }, 0)
  expect(context.globalCompositeOperation).toBe('source-over')
})

function stroke(width: number, points: { x: number, y: number }[]): RedactionStroke {
  return { width, points }
}

describe('paint_redaction_stroke', () => {
  it('draws a tap as a filled dot of the brush width', () => {
    const { calls, context } = fake_context()

    paint_redaction_stroke(context, stroke(20, [{ x: 5, y: 6 }]), 0)

    expect(calls).toEqual(['save', 'beginPath', 'arc 5 6 10', 'fill #000000', 'restore'])
  })

  it('lines through every point of a drag', () => {
    const { calls, context } = fake_context()

    paint_redaction_stroke(context, stroke(4, [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 3 }]), 0)

    expect(calls).toEqual([
      'save',
      'beginPath',
      'moveTo 0 0',
      'lineTo 1 1',
      'lineTo 2 3',
      'stroke 4',
      'restore',
    ])
  })

  it('starts from `from`, so an in-flight drag only paints its newest segment', () => {
    const { calls, context } = fake_context()
    const points = [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 3 }]

    paint_redaction_stroke(context, stroke(4, points), points.length - 1)

    expect(calls).toContain('moveTo 2 3')
    expect(calls.filter(call => call.startsWith('lineTo'))).toEqual([])
  })

  it('draws nothing for a stroke with no points', () => {
    const { calls, context } = fake_context()

    paint_redaction_stroke(context, stroke(4, []), 0)

    expect(calls).toEqual([])
  })

  it('paints opaque black, so nothing shows through the redaction', () => {
    const { context } = fake_context()

    paint_redaction_stroke(context, stroke(4, [{ x: 0, y: 0 }, { x: 1, y: 1 }]), 0)

    expect(context.fillStyle).toBe('#000000')
    expect(context.strokeStyle).toBe('#000000')
  })
})
