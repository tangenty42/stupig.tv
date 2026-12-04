import type { Diagnostic } from '@codemirror/lint'
import type { MarkdownDocument, SourceRange } from './core.ts'
import type { DemoPreviewImage } from './demo-image-preview.tsx'
import type { MarkdownImageActivation, MarkdownLinkActivation, MarkdownRenderers } from './vue.tsx'
import { closeBrackets, closeBracketsKeymap, startCompletion } from '@codemirror/autocomplete'
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { minimalSetup } from 'codemirror'
import { createApp, defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { createMarkdown } from './core.ts'
import { demoCompletion, demoTargets } from './demo-completion.ts'
import { DemoImagePreview } from './demo-image-preview.tsx'
import { attachMarkdownScrollSync, containerHighlighting, createMarkdownEditor, markdownCompletionShortcut } from './editor.ts'
import { attachMarkdownStickyHeadings, MarkdownView } from './vue.tsx'
import './demo.css'
import './sticky-headings.css'

const example = `# 回合制规则

回合分为**队际交替**和队内轮换。赛制的**『团队协作』模式**说明了指挥权怎样交接。

## 开局布阵

![<ul><li>开局时每队把棋子放回两边。</li><li>图注也支持 **强调** 和 [规则附件](att://规则.txt)。</li></ul>](att://场地.png)

双方各有三枚棋子。开球前先检查场地边界，确认所有棋子都在本方一半。

### 队长与顺序

- 抽签确定先开球的一方。
- 各队确定自己的行动顺序。
- 队长记录本轮已经行动的队员。

## 回合推进

一轮内双方交替行动。轮到某队时，由该队下一名未行动的队员完成一次移动。

### 换边与重新开球

进球后先记分，再把双方棋子放回开局位置。由失球一方重新开球。

<carousel>
[](att://规则.txt) [](content://比赛档案)
</carousel>

[[赛制说明](att://规则.txt) 比赛档案](content://比赛档案)

> [!NOTE] 补全测试
> 编辑链接地址或输入 @ 查找资源。也可以按 Alt + / 主动打开补全。

<good>
这段是 **机密样例**。切换机密显示即可预览可见和遮盖状态。
</good>

待补 [记分表](att://未上传.txt)。

# 比赛记录

## 进球复盘

蓝队从中路推进，橙队在右侧回防。点击场地图可以放大查看，也可以切换到另一张图。

![终场前的场地与棋子位置](att://复盘.png)

### 记录每一轮

| 轮次 | 得分方 | 比分 |
| --- | --- | --- |
| 第一轮 | 蓝队 | 1 比 0 |
| 第二轮 | 橙队 | 1 比 1 |
| 第三轮 | 蓝队 | 2 比 1 |

## 收场

确认双方签字后收起棋子。把每轮的结果和复盘图一起归档。`

function pitchImage(replay = false) {
  const canvas = document.createElement('canvas')
  canvas.width = 960
  canvas.height = 400
  const context = canvas.getContext('2d')!
  const ink = context.createLinearGradient(0, 0, 900, 400)
  ink.addColorStop(0, '#1e504a')
  ink.addColorStop(1, '#214047')
  context.fillStyle = ink
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#ffffff0d'
  for (let x = 100; x < 860; x += 96)
    context.fillRect(x, 44, 48, 312)
  context.lineWidth = 2
  context.strokeStyle = '#b6dbcb'
  context.strokeRect(64, 44, 832, 312)
  context.strokeRect(64, 111, 135, 178)
  context.strokeRect(761, 111, 135, 178)
  context.beginPath()
  context.moveTo(480, 44)
  context.lineTo(480, 356)
  context.stroke()
  context.beginPath()
  context.arc(480, 200, 54, 0, Math.PI * 2)
  context.stroke()
  const home: [number, number][] = replay ? [[440, 236], [542, 164], [613, 202]] : [[160, 200], [282, 123], [282, 278]]
  const visitors: [number, number][] = replay ? [[785, 205], [674, 157], [709, 258]] : [[800, 200], [678, 123], [678, 278]]
  for (const [x, y, color] of [... home.map(([x, y]) => [x, y, '#acf2ca'] as const), ... visitors.map(([x, y]) => [x, y, '#ffc190'] as const)]) {
    context.fillStyle = color
    context.beginPath()
    context.arc(x, y, 12, 0, Math.PI * 2)
    context.fill()
  }
  context.fillStyle = '#fdf5e2'
  context.beginPath()
  context.arc(replay ? 637 : 480, 200, 7, 0, Math.PI * 2)
  context.fill()
  return canvas.toDataURL()
}

const highlights = HighlightStyle.define([
  { tag: tags.heading, color: '#203b3a', fontWeight: '700' },
  { tag: tags.strong, color: '#6c3979', fontWeight: '700' },
  { tag: tags.emphasis, color: '#3745a0', fontStyle: 'italic' },
  { tag: tags.link, color: '#195b70' },
  { tag: tags.url, color: '#136866' },
  { tag: tags.tagName, color: '#a05036' },
  { tag: tags.quote, color: '#53665b' },
  { tag: tags.comment, color: '#697873', fontStyle: 'italic' },
  { tag: tags.processingInstruction, color: '#926021' },
  { tag: tags.monospace, color: '#6f542a' },
])

const customRenderers: MarkdownRenderers = {
  heading: ({ node, renderChildren, defaultRender }) => node.level === 1
    ? <h1 class="tsx-title">{renderChildren()}</h1>
    : defaultRender(),
  image: ({ url, renderMedia, renderChildren, defaultRender }) => url?.startsWith('data:image/png;')
    ? (
        <figure class="tsx-image">
          {renderMedia()}
          <figcaption class="tsx-caption">{renderChildren()}</figcaption>
        </figure>
      )
    : defaultRender(),
}

const Demo = defineComponent({
  setup() {
    const markdown = createMarkdown()
    const editor = createMarkdownEditor(markdown, {
      completion: demoCompletion,
      knownDestinations: demoTargets.map(target => target.destination),
    })
    const mount = ref<HTMLElement | null>(null)
    const previewPane = ref<HTMLElement | null>(null)
    const current = shallowRef<MarkdownDocument>()
    const issues = shallowRef<Diagnostic[]>([])
    const inspector = ref<'diagnostics' | 'references'>('diagnostics')
    const mode = ref<'default' | 'tsx'>('tsx')
    const revealPrivate = ref(false)
    const linkStatus = ref('')
    const imagePreview = shallowRef<{ images: DemoPreviewImage[], index: number, trigger: HTMLElement | null }>()
    let view: EditorView | undefined
    let detachPreview: (() => void) | undefined
    let pitch = ''
    let replay = ''

    function update(state: EditorState) {
      const document = editor.read(state)
      if (document && document !== current.value) {
        current.value = document
        issues.value = editor.diagnostics(document)
        linkStatus.value = ''
      }
    }

    function resolveDestination(value: string) {
      if (value === 'att://场地.png')
        return pitch
      if (value === 'att://复盘.png')
        return replay
      if (value === 'att://规则.txt')
        return '#demo-notes'
      if (value === 'content://比赛档案')
        return '#preview'
      if (/^iframe:\/\/player\.bilibili\.com\/player\.html(?:[?#]|$)/i.test(value))
        return `https://${value.slice('iframe://'.length)}`
      if (/^(?:https?:\/\/|mailto:|#|\/(?!\/))/i.test(value))
        return value
      return null
    }

    function openLink({ node, url, event }: MarkdownLinkActivation) {
      if (! url) {
        linkStatus.value = '链接无效~'
        event.preventDefault()
        return
      }
      linkStatus.value = ''
      if (event instanceof MouseEvent && (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey))
        return
      const destination = node.destination?.value
      if (destination === 'att://规则.txt') {
        event.preventDefault()
        const content = new Blob(['回合制规则\n\n蓝橙双方交替行动，进球后由失球一方重新开球。\n'], { type: 'text/plain;charset=utf-8' })
        const downloadUrl = URL.createObjectURL(content)
        const link = document.createElement('a')
        link.href = downloadUrl
        link.download = '规则.txt'
        link.click()
        setTimeout(() => URL.revokeObjectURL(downloadUrl), 1_000)
      }
      else if (destination === 'content://比赛档案') {
        event.preventDefault()
        const record = current.value?.nodes.find(node => node.kind === 'heading' && node.children?.[0]?.text === '比赛记录')
        const anchor = record && previewPane.value?.querySelector<HTMLElement>(`.md-section-heading[data-from="${record.from}"]`)
        if (anchor) {
          anchor.scrollIntoView({ block: 'start', behavior: 'instant' })
          anchor.tabIndex = - 1
          anchor.focus({ preventScroll: true })
        }
        else {
          linkStatus.value = '当前样例里找不到比赛记录'
        }
      }
    }

    function openImage({ url, alt, event }: MarkdownImageActivation) {
      const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
      const buttons = [... (previewPane.value?.querySelectorAll<HTMLElement>('.md-image-trigger') ?? [])]
      const images: DemoPreviewImage[] = []
      let index = - 1
      for (const button of buttons) {
        const image = button.querySelector('img')
        if (! image)
          continue
        if (button === trigger)
          index = images.length
        images.push({ url: image.currentSrc || image.src, alt: image.alt })
      }
      if (index >= 0)
        imagePreview.value = { images, index, trigger }
      else
        imagePreview.value = { images: [{ url, alt }], index: 0, trigger }
    }

    function closeImage() {
      const trigger = imagePreview.value?.trigger
      imagePreview.value = undefined
      if (trigger)
        void nextTick(() => trigger.isConnected && trigger.focus({ preventScroll: true }))
    }

    watch([current, revealPrivate, mode], () => {
      if (imagePreview.value)
        closeImage()
    })

    function select(range: SourceRange) {
      if (view) {
        view.dispatch({ selection: { anchor: range.from, head: range.to }, effects: EditorView.scrollIntoView(range.from, { y: 'center' }) })
        view.focus()
      }
    }

    function reset() {
      if (view)
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: example }, selection: { anchor: 0 }, scrollIntoView: true })
    }

    function showCompletion() {
      if (! view)
        return
      view.focus()
      startCompletion(view)
    }

    onMounted(() => {
      pitch = pitchImage()
      replay = pitchImage(true)
      view = new EditorView({
        parent: mount.value!,
        state: EditorState.create({
          doc: example,
          extensions: [
            minimalSetup,
            lineNumbers(),
            highlightActiveLineGutter(),
            highlightActiveLine(),
            foldGutter(),
            bracketMatching(),
            closeBrackets(),
            keymap.of([... closeBracketsKeymap, ... foldKeymap]),
            ... editor.extensions,
            EditorView.lineWrapping,
            EditorView.contentAttributes.of({ 'aria-label': 'Markdown 源码' }),
            syntaxHighlighting(highlights),
            containerHighlighting,
            EditorView.updateListener.of((event) => {
              if (event.docChanged || syntaxTree(event.startState) !== syntaxTree(event.state))
                update(event.state)
            }),
          ],
        }),
      })
      update(view.state)
      if (previewPane.value) {
        const stopHeadings = attachMarkdownStickyHeadings(previewPane.value)
        const stopScroll = attachMarkdownScrollSync(view, previewPane.value)
        detachPreview = () => {
          stopScroll()
          stopHeadings()
        }
      }
    })
    onBeforeUnmount(() => {
      detachPreview?.()
      view?.destroy()
    })

    return () => (
      <div class="lab">
        <header class="lab-header">
          <div class="lab-identity">
            <span class="lab-mark" aria-hidden="true">Md</span>
            <div>
              <h1>档案 Markdown 原型</h1>
              <p>代码高亮、诊断和 Vue TSX 预览</p>
            </div>
          </div>
          <div class="lab-actions">
            <button type="button" onClick={reset}>恢复样例</button>
            <button type="button" class="primary" aria-keyshortcuts="Alt+/" onClick={showCompletion}>
              补全
              <span aria-hidden="true">↗</span>
            </button>
          </div>
        </header>

        <main class="lab-workbench">
          <section class="lab-panel lab-editor" aria-labelledby="editor-title">
            <header class="panel-header">
              <h2 id="editor-title">源码</h2>
              <kbd>{markdownCompletionShortcut}</kbd>
            </header>
            <div ref={mount} class="editor-frame" />
            <div class="inspector" id="demo-notes">
              <div class="inspector-tabs" aria-label="编辑器信息">
                <button type="button" aria-pressed={inspector.value === 'diagnostics'} onClick={() => { inspector.value = 'diagnostics' }}>
                  诊断
                  {' '}
                  <span>{issues.value.length}</span>
                </button>
                <button type="button" aria-pressed={inspector.value === 'references'} onClick={() => { inspector.value = 'references' }}>
                  直接引用
                  {' '}
                  <span>{current.value?.references.length ?? 0}</span>
                </button>
              </div>
              <div class="inspector-body">
                {inspector.value === 'diagnostics'
                  ? (issues.value.length
                      ? issues.value.map(issue => (
                          <button type="button" class="inspector-row" key={`${issue.from}:${issue.message}`} onClick={() => select(issue)}>
                            <span class="diagnostic-dot" aria-hidden="true" />
                            <span>{issue.message}</span>
                            <span class="row-meta">{issue.source}</span>
                          </button>
                        ))
                      : <p class="inspector-empty">当前没有诊断</p>)
                  : (current.value?.references.length
                      ? current.value.references.map(reference => (
                          <button type="button" class="inspector-row" key={reference.from} onClick={() => select(reference.destination)}>
                            <code>{reference.destination.value}</code>
                            <span class="row-meta">
                              {reference.destination.from}
                              –
                              {reference.destination.to}
                            </span>
                          </button>
                        ))
                      : <p class="inspector-empty">当前没有直接引用</p>)}
              </div>
            </div>
          </section>

          <section class="lab-panel lab-preview" id="preview" aria-labelledby="preview-title">
            <header class="panel-header">
              <h2 id="preview-title">预览</h2>
              <div class="preview-mode" aria-label="渲染模式">
                <button type="button" aria-pressed={mode.value === 'default'} onClick={() => { mode.value = 'default' }}>默认</button>
                <button type="button" aria-pressed={mode.value === 'tsx'} onClick={() => { mode.value = 'tsx' }}>自定义 TSX</button>
              </div>
            </header>
            <div ref={previewPane} class="preview-view">
              {current.value && (
                <MarkdownView
                  document={current.value}
                  resolveDestination={resolveDestination}
                  renderers={mode.value === 'tsx' ? customRenderers : undefined}
                  showPrivate={revealPrivate.value}
                  stickyHeadings={true}
                  onOpenLink={openLink}
                  onOpenImage={openImage}
                />
              )}
            </div>
            <footer class="preview-footer">
              <label>
                <input type="checkbox" checked={revealPrivate.value} onChange={(event) => { revealPrivate.value = (event.target as HTMLInputElement).checked }} />
                {' '}
                显示机密样例
              </label>
              <span class="preview-link-status" role="status">{linkStatus.value}</span>
            </footer>
          </section>
        </main>
        {imagePreview.value && <DemoImagePreview images={imagePreview.value.images} initialIndex={imagePreview.value.index} onClose={closeImage} />}
      </div>
    )
  },
})

createApp({ render: () => h(Demo) }).mount('#app')
