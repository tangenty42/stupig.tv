// Pure helpers behind the 删减版 (redaction) editor: the stroke model it paints
// with, and the BMP encoder browsers' `canvas.toBlob` cannot provide (it only
// speaks PNG, JPEG and WebP). Coordinates and widths are in image pixels, so
// what the overlay shows and what gets exported are the same drawing.
// The current editor exports PNG and keeps the transparent canvas background.

export interface RedactionPoint {
  x: number
  y: number
}

/** One continuous drag: the brush width is captured when it starts. */
export interface RedactionStroke {
  erase?: boolean
  width: number
  points: RedactionPoint[]
}

/** Redaction ink: opaque black, so nothing shows through whatever it covers. */
const redaction_ink = '#000000'

/** Paints one stroke; `from` skips the leading segments already on the canvas. */
export function paint_redaction_stroke(ctx: CanvasRenderingContext2D, stroke: RedactionStroke, from: number) {
  const { points, width } = stroke
  if (! points.length)
    return
  ctx.save()
  ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over'
  ctx.fillStyle = redaction_ink
  ctx.strokeStyle = redaction_ink
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = width
  // A tap is a single point: a zero-length path draws nothing, so it becomes a dot.
  if (points.length === 1) {
    const [first] = points
    ctx.beginPath()
    ctx.arc(first!.x, first!.y, width / 2, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
    return
  }
  const start = points[from]!
  ctx.beginPath()
  ctx.moveTo(start.x, start.y)
  for (let index = from + 1; index < points.length; index ++) {
    const point = points[index]!
    ctx.lineTo(point.x, point.y)
  }
  ctx.stroke()
  ctx.restore()
}
