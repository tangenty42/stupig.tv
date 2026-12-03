import type { StoryHtmlResourceOption } from './editor.ts'
import type { ArchiveDestinationKind } from './preview.ts'
import type { ArchiveReferenceCheck } from './references.ts'
import { formatArchiveReference, parseArchiveReference } from './references.ts'

export const demoSource = `---
title: 周末球场手记
labels:
  - 运动
  - 现场记录
time: 2026/11/29
desc: 从分队到终场，记一场五人制练习赛。
cover: att://球场示意 [终稿].png
---

<h2>开场安排</h2>
<p>开局先分队，按 <strong>队际交替、队内轮换</strong> 的顺序上场。赛前检查场地和球门，哨声响起再开球。</p>

<p>规则和记分方式见 <link-card src="att://比赛指南.txt">比赛指南及 <link-card src="att://计分表.txt">计分表</link-card></link-card>，也可以打开 <link-card src="content://周末赛规则">规则档案</link-card>。</p>

<h2>记分与轮换</h2>
<p>足球完全越过门线时记一分。每进一球，两队回到中线两侧，由失分方开球。</p>
<file-card src="att://比赛指南.txt" />
<file-card src="att://O'Neil 计分表 [终稿]@赛后.txt" />

<good>
  <p>内部备注：下次练习前重新核对备用钥匙。</p>
</good>

<h2>站位复盘</h2>
<carousel>
  <image-card src="att://进攻站位.png">进攻时往两侧拉开。练习时可参考 <link-card src="att://比赛指南.txt">比赛指南</link-card>。</image-card>
  <image-card src="att://防守站位.png">防守时收紧中路。</image-card>
</carousel>
`

type Point = readonly [number, number]

function fieldImage(firstTeam: readonly Point[], secondTeam: readonly Point[]) {
  const canvas = document.createElement('canvas')
  canvas.width = 1000
  canvas.height = 460
  const ctx = canvas.getContext('2d')!
  const turf = ctx.createLinearGradient(0, 0, 1000, 460)
  turf.addColorStop(0, '#234538')
  turf.addColorStop(1, '#142e24')
  ctx.fillStyle = turf
  ctx.fillRect(0, 0, 1000, 460)

  ctx.fillStyle = '#fff1'
  for (let x = 54; x < 946; x += 148)
    ctx.fillRect(x, 38, 74, 384)

  ctx.strokeStyle = '#e4ead6a0'
  ctx.lineWidth = 2
  ctx.strokeRect(54, 38, 892, 384)
  ctx.strokeRect(54, 124, 146, 212)
  ctx.strokeRect(800, 124, 146, 212)
  ctx.strokeRect(54, 175, 55, 110)
  ctx.strokeRect(891, 175, 55, 110)
  ctx.strokeRect(37, 199, 17, 62)
  ctx.strokeRect(946, 199, 17, 62)
  ctx.beginPath()
  ctx.moveTo(500, 38)
  ctx.lineTo(500, 422)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(500, 230, 62, 0, 2 * Math.PI)
  ctx.stroke()

  ctx.fillStyle = '#efefdc'
  for (const x of [151, 500, 849]) {
    ctx.beginPath()
    ctx.arc(x, 230, 3, 0, 2 * Math.PI)
    ctx.fill()
  }

  for (const [team, color] of [[firstTeam, '#f5d67d'], [secondTeam, '#9adebb']] as const) {
    ctx.fillStyle = color
    ctx.strokeStyle = '#192e26'
    ctx.lineWidth = 3
    for (const [x, y] of team) {
      ctx.beginPath()
      ctx.arc(x, y, 12, 0, 2 * Math.PI)
      ctx.fill()
      ctx.stroke()
    }
  }

  return canvas.toDataURL('image/png')
}

export function createDemoResources() {
  type ResourceKind = 'image' | 'file' | 'story'
  const targets = new Map<string, { url: string, kind: ResourceKind }>()
  const objectUrls: string[] = []
  const options: StoryHtmlResourceOption[] = []

  function add(label: string, kind: ResourceKind, value: string, detail: string) {
    const src = formatArchiveReference(kind === 'story' ? 'content' : 'att', label)
    if (! src)
      throw new Error(`样例资源名称无效：${label}`)
    options.push({ label, src, kind, type: kind, detail })
    const url = kind === 'image' ? value : URL.createObjectURL(new Blob([value], { type: 'text/plain;charset=utf-8' }))
    if (kind !== 'image')
      objectUrls.push(url)
    targets.set(parseArchiveReference(src)!.key, { url, kind })
  }

  const startingTeam = [[125, 230], [265, 138], [265, 315], [415, 145], [415, 310]] as const
  const opposingTeam = startingTeam.map(([x, y]) => [1000 - x, y] as const)
  const overview = fieldImage(startingTeam, opposingTeam)
  add('球场示意.png', 'image', overview, '图片 · PNG')
  add('球场示意 [终稿].png', 'image', overview, '图片 · PNG')
  add('进攻站位.png', 'image', fieldImage([[125, 230], [325, 118], [375, 337], [530, 73], [650, 321]], opposingTeam), '图片 · PNG')
  add('防守站位.png', 'image', fieldImage([[125, 230], [232, 170], [232, 290], [328, 179], [328, 281]], opposingTeam), '图片 · PNG')
  add('比赛指南.txt', 'file', '赛前确认场地和球门。每次进球后在中线重新开球。', '附件 · TXT')
  add('计分表.txt', 'file', '主队：______\n客队：______\n记录人：______', '附件 · TXT')
  add('O\'Neil 计分表 [终稿]@赛后.txt', 'file', '主队：5\n客队：4', '附件 · TXT')
  add('周末赛规则', 'story', '周末赛规则\n\n五人制，进球后由失分方在中线开球。', '档案')
  add('周末赛: 复盘 (终稿)', 'story', '周末赛复盘\n\n记分和换人记录。', '档案')

  const checkReference: ArchiveReferenceCheck = (reference, { tag, attribute }) => {
    const target = targets.get(reference.key)
    const needsImage = attribute === 'cover' || tag === 'image-card'
    return !! target && (! needsImage || target.kind === 'image')
  }

  return {
    options,
    checkReference,
    resolve(source: string, kind: ArchiveDestinationKind) {
      const reference = parseArchiveReference(source)
      if (! reference)
        return /^(?:https?:|mailto:|tel:)/i.test(source) ? source : null
      const target = targets.get(reference.key)
      const needsImage = kind === 'image' || kind === 'cover'
      return target && (! needsImage || target.kind === 'image') ? target.url : null
    },
    dispose() {
      for (const url of objectUrls)
        URL.revokeObjectURL(url)
    },
  }
}
