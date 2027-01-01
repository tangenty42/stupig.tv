import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Window } from 'happy-dom'
import tailwindcss from 'tailwindcss'
import resolveConfig from 'tailwindcss/resolveConfig.js'
import { expect, it } from 'vitest'
import { compileStyleAsync, parse } from 'vue/compiler-sfc'
import tailwind_config from '../../tailwind.config'

const scope = 'data-v-story-editor'
const diagnostics = [{ code: 'E14', severity: 'error' }, { code: 'W28', severity: 'warning' }] as const
const { colors } = resolveConfig(tailwind_config).theme
const severity_palette = { error: colors.red, warning: colors.amber }
const small_text_contrast = 4.5

function rgb(color: string) {
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(color)?.[1]
  if (hex) {
    const pairs = hex.length <= 4 ? Array.from(hex, digit => digit.repeat(2)) : hex.match(/../g)!
    const [red, green, blue, alpha = 255] = pairs.map(pair => Number.parseInt(pair, 16))
    return { channels: [red!, green!, blue!], opacity: alpha / 255 }
  }
  const match = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(color)
  if (! match)
    throw new Error(`Expected a computed RGB color, got ${JSON.stringify(color)}`)
  return { channels: [Number(match[1]), Number(match[2]), Number(match[3])], opacity: Number(match[4] ?? 1) }
}

function luminance(color: number[]) {
  const weights = [0.2126, 0.7152, 0.0722]
  return color.reduce((total, channel, index) => {
    const srgb = channel / 255
    const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
    return total + linear * weights[index]!
  }, 0)
}

function contrast(foreground: number, background: number) {
  return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
}

function diagnostic_row({ code, severity }: typeof diagnostics[number], in_list: boolean) {
  const tag = in_list ? 'button' : 'span'
  return `<${tag} class="editor-diagnostic-row" data-severity="${severity}"${in_list ? ` ${scope}` : ''}>
    <span class="editor-diagnostic-code">${code}</span>
    <span class="editor-diagnostic-message">诊断消息</span>
    <span class="editor-diagnostic-source">format</span>
  </${tag}>`
}

async function read_diagnostic_styles(css: string, dark: boolean) {
  const window = new Window()
  const document = window.document
  try {
    // The color mode class belongs to the page and has no Vue scope attribute.
    document.documentElement.classList.toggle('dark', dark)
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    const tooltip_items = diagnostics.map(diagnostic => `<li class="cm-diagnostic cm-diagnostic-${diagnostic.severity}">
      <span class="cm-diagnosticText">${diagnostic_row(diagnostic, false)}</span>
    </li>`).join('')
    document.body.innerHTML = `<div class="editor-column" ${scope}>
      <div class="editor-issues" ${scope}>${diagnostics.map(diagnostic => diagnostic_row(diagnostic, true)).join('')}</div>
      <div class="cm-editor">
        <div class="cm-tooltip cm-tooltip-hover">
          <ul class="cm-tooltip-lint cm-tooltip-section">${tooltip_items}</ul>
          <div class="cm-reference-path cm-tooltip-section">story://aaa</div>
        </div>
        <ul class="cm-tooltip cm-tooltip-lint">${tooltip_items}</ul>
      </div>
    </div>`
    const surfaces = ['.editor-issues', '.cm-tooltip-hover', '.cm-tooltip.cm-tooltip-lint'].map((selector) => {
      const container = document.querySelector(selector)!
      const shell = window.getComputedStyle(container)
      const row = window.getComputedStyle(container.querySelector('.editor-diagnostic-row')!)
      return {
        surface: { color: shell.backgroundColor, image: shell.backgroundImage, border: shell.borderColor },
        text: { color: row.color, font: row.fontFamily, size: row.fontSize, line_height: row.lineHeight },
        codes: diagnostics.map(({ severity }) => {
          const code = window.getComputedStyle(container.querySelector(`[data-severity="${severity}"] .editor-diagnostic-code`)!)
          return { severity, color: code.color, font: code.fontFamily }
        }),
        source_font: window.getComputedStyle(container.querySelector('.editor-diagnostic-source')!).fontFamily,
      }
    })
    const reference_color = window.getComputedStyle(document.querySelector('.cm-reference-path')!).color
    return { surfaces, reference_color }
  }
  finally {
    await window.happyDOM.close()
  }
}

it('matches diagnostics and reference hover text in light and dark mode', async () => {
  const filename = fileURLToPath(new URL('../../app/components/MyContent/Stml/Editor.vue', import.meta.url))
  const source = await readFile(filename, 'utf8')
  const { descriptor } = parse(source, { filename })
  const style = descriptor.styles.find(style => style.scoped && style.content.includes('.editor-issues'))!
  // Nuxt runs Tailwind before Vue adds the scope attribute to selectors.
  const compiled = await compileStyleAsync({
    filename,
    id: scope,
    source: style.content,
    scoped: true,
    postcssPlugins: [tailwindcss({ ... tailwind_config, content: [{ raw: source, extension: 'vue' }] })],
  })
  expect(compiled.errors).toEqual([])

  const [light, dark] = await Promise.all([false, true].map(mode => read_diagnostic_styles(compiled.code, mode)))
  for (const [theme, { surfaces, reference_color }] of [['light', light], ['dark', dark]] as const) {
    const [list, text_hover, gutter_hover] = surfaces
    expect(text_hover, `${theme} text hover`).toEqual(list)
    expect(gutter_hover, `${theme} gutter hover`).toEqual(list)

    const { surface, text, codes } = list!
    expect(reference_color, `${theme} reference path`).toBe(text.color)
    const base = rgb(surface.color)
    expect(base.opacity, `${theme} panel surface opacity`).toBe(1)
    // Include the rendered gradient stops over the base, even when all three surfaces match.
    const stops = surface.image.match(/rgba?\([^)]*\)|#[\da-f]{3,8}\b/gi) ?? []
    const painted_colors = [base.channels, ... stops.map((stop) => {
      const { channels, opacity } = rgb(stop)
      return channels.map((channel, index) => opacity * channel + (1 - opacity) * base.channels[index]!)
    })]
    const backgrounds = painted_colors.map(luminance)
    const message = luminance(rgb(text.color).channels)
    for (const background of backgrounds) {
      expect(theme === 'dark' ? background < message : background > message, `${theme} text must use the theme's contrast polarity`).toBe(true)
      expect(contrast(message, background), `${theme} message contrast`).toBeGreaterThanOrEqual(small_text_contrast)
    }
    for (const { severity, color } of codes) {
      const { channels } = rgb(color)
      const hex = `#${channels.map(channel => channel.toString(16).padStart(2, '0')).join('')}`
      expect(Object.values(severity_palette[severity]), `${theme} ${severity} color`).toContain(hex)
      for (const background of backgrounds)
        expect(contrast(luminance(channels), background), `${theme} ${severity} contrast`).toBeGreaterThanOrEqual(small_text_contrast)
    }
  }
})
