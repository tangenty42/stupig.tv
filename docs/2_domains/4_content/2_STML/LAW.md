# LAW：档案 STML

- 本文档状态：DONE
- 覆盖范围：档案 STML 格式、协议 STML 与之不同的地方、编辑器

## 档案 STML

覆盖档案摘要及正文内容。

```HTML
---
title: 高三下学期
labels:
  - /置顶
  - /拉完了
  - 必看
time: 2026/1 ~ 2026/6
description: 草草草草草
cover: att-id://42
---

<!--
  以上为填写摘要的 Front Matter 区域，YAML 格式。必须从第一行开始
    title 标题：唯一必填，需为纯文本
    labels 标签：斜杠开头的为有特殊效果的标签
    time 事件日期：支持时间点或时间段，日期格式支持 年/月、或 年/月/日；注意，如果是时间段，则起、止日期都应采用相同的日期格式（要么都是 年/月，要么都是 年/月/日）；省略表示无确切时间
    description 说明：需为纯文本
    cover 封面：此处假设本档案的第 42 号附件是能公开展示的『痛苦面具.jpg』（见 SID#2.4.3.LAW）
-->

<p>Front Matter 之后即是正文。</p>

<h1>链接卡片</h1>

<p>
  <link-card src="att-id://42">这里是 caption 插槽，爱写啥写啥</link-card>

  <!--
    - src 属性可识别『蠢猪档案特殊协议头』；
    - 会自动渲染成链接卡片，显示 caption 内容，右侧有 out icon。
  -->
</p>

<h1>附件卡片</h1>

<p>
  <file-card src="att-id://42">这里是 caption 插槽，爱写啥写啥</file-card>

  <!--
    - src 属性可识别『蠢猪档案特殊协议头』；
    - 会自动渲染成附件卡片，显示附件 icon、名称、大小（文件夹为直属 item 个数）等信息，下方贴有 caption 区域； 
    - 点击打开或下载对应附件（文件夹为跳转到附件列表对应位置）；
    - 有权查看的机密附件时（有权之人、或只能看删减版之人）会有特殊样式；
    - 若是无权查看的机密附件（且无删减版），直接显示统一的『无权查看』占位；
    - 附件失效会显示统一的『渲染失败』占位。
  -->
</p>

<h1>档案卡片</h1>

<p>
  <content-card src="story-id://123">这里是 caption 插槽，爱写啥写啥</content-card>

  <!--
    - src 属性可识别『蠢猪档案特殊协议头』；
    - 会自动渲染成档案卡片，显示档案摘要，下方贴有 caption 区域；
    - 点击跳转对应档案；
    - 引用的档案失效会显示统一的『渲染失败』占位。
  -->
</p>

<h1>图片卡片</h1>

<p>
  <image-card src="att-id://42">这里是 caption 插槽，爱写啥写啥</image-card>

  <!--
    - src 属性可识别『蠢猪档案特殊协议头』；
    - 会自动渲染成图片卡片，展示图片、下方贴有 caption 区域；
    - 点击图片可预览对应图片；
    - 若是有权查看的图片类型的机密附件，会有特殊样式；
    - 图片无效会显示统一的『渲染失败』占位。
  -->
</p>

<h1>Carousel</h1>

<carousel>
  <!-- 任意内容。其中所有内容将渲染在可横向滚动的 Carousel 中——超出屏幕时带有提示，提示用户可横向滚动。 -->
</carousel>

<h1>内嵌 iframe（目前仅限 B 站视频播放器）</h1>

<p>
  <iframe-card src="https://player.bilibili.com/player.html?blablabla">这里是 caption 插槽，爱写啥写啥</iframe-card>

  <!-- 可内嵌 B 站视频——src 属性填入在 B 站点击 分享 → 嵌入代码 得到的播放器链接 -->
</p>

<h1>Github 风格 blockquote</h1>

<blockquote var="这里填 info 或 warning 或 error 或 tip，you know m3" title="这是一个标题">
  <!-- 爱写啥写啥 -->
</blockquote>

<h1>机密 STML 内容</h1>

<p>
  <good>？！这是一段机密内容！？</good>
  
  <!-- 解析器会解析 good 元素内所有内容为机密正文内容。对无权查看之人显示『无权查看』占位 -->
</p>

<h1>Lint 警告抑制</h1>

<p>还我双休！！！</p> <!-- suppress: 双休抗议 -->

<!-- 输入 suppress: 后，编辑器会给出本行能够抑制的警告编号供自动补全。该抑制效果仅限当行 -->
```

## 协议 STML

同样是 Front Matter + 正文，与档案 STML 区别如下——

- 保留 `title` 和 `description`，没有标签、事件日期和封面；
- 纯展示的协议可不填询问摘要和适用范围；
- 需要用户回答的协议，点『发布预览』和确认发布时都要有询问摘要（省略 `summary` 就用 `description`），还要填齐适用范围 `scope` 下的四项——
  - 适用对象 `audience`
  - 涉及的信息 `fields`
  - 用途 `purpose`
  - 保留方式 `retention`
- 发布说明在发布时填写；
- 有链接卡片、附件卡片、图片卡片和协议卡片。协议卡片也用 `content-card`，如 `<content-card src="legal-id://6/latest" />`；
- 没有 Carousel、内嵌 iframe 和机密内容。
