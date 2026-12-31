import type { NitroConfig } from 'nuxt/schema'
import { resolve } from 'node:path'
import { production_browser_queries, production_css_targets } from './config/browser-targets'
import { browser_regexp_plugin } from './config/browser-transforms'
import { load_settings } from './config/lib/loader'
import { public_config_defaults } from './config/lib/schema'
import primevue_prefetch from './config/primevue-prefetch'
import { primevue_preset } from './config/primevue-preset'
import { thirdsword_aliases } from './config/thirdsword'
import { style_root_id } from './config/ui-style'
import { load_oss_asset_manifest } from './server/lib/oss-asset-manifest'

const settings = load_settings()
const stml_dependencies = ['@stupig/stml', '@lezer/common', '@lezer/html', '@lezer/lr', 'entities']

const alias = {
  ... thirdsword_aliases(__dirname),
  '@config': resolve(__dirname, './config/lib'),
  '@shared': resolve(__dirname, './server/shared'),
  '@server': resolve(__dirname, './server'),
}

// First-paint loading mask. The CSS and the markup script are inlined into the
// SSR document so the mask covers the page from the first paint until the app is
// hydrated; `app.vue` calls `window.__hide_app_loading_mask()` once hydration finishes.
const app_loading_mask_css = `
#app-loading-mask {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: #ffffff;
  opacity: 1;
  animation: app-loading-mask-breath 2.6s ease-in-out infinite;
}
.dark #app-loading-mask {
  background-color: #0f172a;
}
/* The cover layer breathes: a slow, shallow opacity pulse while the page loads,
   handed over to the scripted fade-out when the app is ready. */
@keyframes app-loading-mask-breath {
  0%, 100% {
    opacity: 1;
  }
  50% {
    opacity: 0.8;
  }
}
#app-loading-mask .app-loading-mask__spinner {
  width: 3rem;
  height: 3rem;
  border: 4px solid rgb(148 163 184 / 0.3);
  border-top-color: #d96c1d;
  border-radius: 9999px;
  animation: app-loading-mask-spin 0.8s linear infinite;
}
@keyframes app-loading-mask-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  #app-loading-mask {
    animation: none;
  }
  #app-loading-mask .app-loading-mask__spinner {
    animation-duration: 2.4s;
  }
}
`

const app_loading_mask_script = `
(function () {
  var mask_id = 'app-loading-mask'
  if (document.getElementById(mask_id)) {
    return
  }
  var mask = document.createElement('div')
  mask.id = mask_id
  mask.setAttribute('aria-hidden', 'true')
  var spinner = document.createElement('span')
  spinner.className = 'app-loading-mask__spinner'
  mask.appendChild(spinner)
  document.body.insertBefore(mask, document.body.firstChild)
  var hiding = false
  function remove_mask() {
    window.clearTimeout(deadline)
    mask.remove()
  }
  function fade_mask() {
    if (!mask.isConnected) {
      return
    }
    // Hand off the current breath opacity without flashing back to 1.
    var opacity = window.getComputedStyle(mask).opacity
    if (typeof mask.animate === 'function') {
      var fade = mask.animate([{ opacity: opacity }, { opacity: 0 }], {
        duration: 500,
        easing: 'ease-in-out',
        fill: 'forwards',
      })
      fade.onfinish = remove_mask
      fade.oncancel = remove_mask
    } else {
      mask.style.opacity = opacity
      mask.style.animation = 'none'
      mask.style.transition = 'opacity 500ms ease-in-out'
      mask.addEventListener('transitionend', remove_mask)
      window.requestAnimationFrame(function () { mask.style.opacity = '0' })
    }
  }
  window.__hide_app_loading_mask = function () {
    if (hiding) {
      return
    }
    hiding = true
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      remove_mask()
      return
    }
    // Hydration may finish in the middle of a long task. Start the fade on
    // a render frame, not against a timer that can expire before the next paint.
    window.requestAnimationFrame(fade_mask)
  }
  // Also release a suspended animation or a page that never gets a frame.
  window.setTimeout(window.__hide_app_loading_mask, 15000)
  var deadline = window.setTimeout(remove_mask, 16000)
})()
`

export default defineNuxtConfig({
  compatibilityDate: '2026-06-22',
  ignore: ['**/*.test.ts', '**/*.spec.ts'],
  alias,

  components: {
    dirs: [{
      path: '~/components',
      // Only Vue SFCs are components; their TypeScript logic lives in app/features.
      extensions: ['vue'],
    }],
  },

  devServer: {
    port: Number(process.env.APP_PORT) || 3042,
  },

  typescript: {
    appTsConfig: {
      compilerOptions: {
        // Merged into Nuxt's default lib list; types FileSystemDirectoryHandle.values() for folder uploads.
        lib: ['dom.asynciterable'],
      },
    },
  },

  runtimeConfig: {
    public: public_config_defaults,
  },

  experimental: {
    // Let the update prompt protect drafts and uploads before a full reload.
    checkOutdatedBuildInterval: false,
    emitRouteChunkError: 'manual',
  },

  devtools: { enabled: false },
  build: {
    transpile: ['primevue'],
  },
  postcss: {
    plugins: {
      tailwindcss: {},
      autoprefixer: {},
    },
  },
  vite: {
    plugins: [browser_regexp_plugin()],
    ssr: {
      noExternal: stml_dependencies,
    },
    build: {
      sourcemap: true,
      cssTarget: production_css_targets,
      cssMinify: 'lightningcss',
      cssCodeSplit: true,
    },
    server: {
      allowedHosts: true,
    },
    optimizeDeps: {
      include: [
        '@primevue/forms',
        'zod',
        '@primevue/forms/resolvers/zod',
        'cropperjs',
        'viewerjs',
        'mqtt',
      ],
    },
  },
  nitro: {
    // 相对路径(相对项目根)。不要写 /app/... 这类容器内绝对路径:
    // rollup 会把它按文件系统绝对路径解析,Windows 本地变成 C:\app\... 导致
    // "Cannot find module" 报错。相对路径在容器(/app)和本地都能正确解析。
    errorHandler: './server/error-handler.ts',
    externals: {
      inline: ['pinia', 'yaml', ... stml_dependencies],
    },
  },
  hooks: {
    'nitro:config': (config: NitroConfig & { dev?: boolean }) => {
      if (config.dev)
        return
      config.virtual ??= {}
      config.virtual['@server/lib/oss-asset-manifest'] = async () => {
        const assets = await load_oss_asset_manifest(resolve(__dirname, 'public/assets'))
        return `const manifest = ${JSON.stringify(assets)}; export async function load_oss_asset_manifest() { return manifest }`
      }
    },
  },
  modules: [
    './config/lib/nuxt-module',
    './config/dev-mqtt-proxy',
    '@pinia/nuxt',
    '@primevue/nuxt-module',
    primevue_prefetch,
    '@nuxtjs/color-mode',
    '@nuxt/icon',
    '@teages/nuxt-legacy',
    '@vueuse/nuxt',
    '@nuxtjs/sitemap',
    '@nuxtjs/robots',
  ],
  icon: {
    customCollections: [{ prefix: 'stupig', dir: resolve(__dirname, 'public/imgs'), recursive: true }],
    // Runtime icon CSS bypasses Vite's static selector lowering.
    cssWherePseudo: false,
    clientBundle: {
      includeCustomCollections: true,
      sizeLimitKb: 640,
      // Scan bundles every icon named as a literal in source (the regex also
      // catches `lucide:*` strings inside dynamic bindings), so first-use
      // icons never fetch their CSS a roundtrip late and flash zero-width.
      // The default glob skips .ts/.js, where this project's icon literals
      // live (app/utils), so it must be extended.
      scan: {
        globInclude: ['**/*.{vue,ts,js,jsx,tsx,md,mdc,mdx,yml,yaml}'],
      },
    },
  },
  site: {
    name: 'Stupig 蠢猪小组',
  },
  sitemap: {
    sources: ['/api/hooks/sitemap/urls'],
    exclude: ['/admin/**', '/story/*/edit'],
  },
  robots: {
    disallow: ['/admin', '/story/*/edit'],
  },
  primevue: {
    options: {
      inputVariant: 'filled',
      ripple: true,
      locale: {
        // --- Filter match modes ---
        startsWith: '开头是',
        contains: '包含',
        notContains: '不包含',
        endsWith: '结尾是',
        equals: '等于',
        notEquals: '不等于',
        noFilter: '无筛选',
        lt: '小于',
        lte: '小于等于',
        gt: '大于',
        gte: '大于等于',
        dateIs: '日期等于',
        dateIsNot: '日期不等于',
        dateBefore: '日期早于',
        dateAfter: '日期晚于',

        // --- Filter panel ---
        clear: '清除',
        apply: '应用',
        matchAll: '全部匹配',
        matchAny: '匹配任一',
        addRule: '添加规则',
        removeRule: '移除规则',

        // --- Confirmation ---
        accept: '确定',
        reject: '取消',

        // --- File upload ---
        choose: '选择',
        upload: '上传',
        cancel: '取消',
        completed: '已完成',
        pending: '等待中',

        // --- Date/Time ---
        chooseYear: '选择年份',
        chooseMonth: '选择月份',
        chooseDate: '选择日期',
        prevDecade: '上一个十年',
        nextDecade: '下一个十年',
        prevYear: '上一年',
        nextYear: '下一年',
        prevMonth: '上个月',
        nextMonth: '下个月',
        prevHour: '上一小时',
        nextHour: '下一小时',
        prevMinute: '上一分钟',
        nextMinute: '下一分钟',
        prevSecond: '上一秒',
        nextSecond: '下一秒',
        am: '上午',
        pm: '下午',
        today: '今天',
        weekHeader: '周',
        showMonthAfterYear: false,
        dateFormat: 'yy 年 m 月 d 日',

        // --- Day / Month names ---
        firstDayOfWeek: 0,
        dayNames: ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'],
        dayNamesShort: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
        dayNamesMin: ['日', '一', '二', '三', '四', '五', '六'],
        monthNames: ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'],
        monthNamesShort: ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'],

        // --- Password strength ---
        weak: '弱',
        medium: '中',
        strong: '强',
        passwordPrompt: '请输入密码',

        // --- Message / Search ---
        emptyFilterMessage: '无匹配结果',
        searchMessage: '找到 {0} 条结果',
        selectionMessage: '已选 {0} 条',
        emptySelectionMessage: '未选择',
        emptySearchMessage: '无匹配结果',
        emptyMessage: '暂无数据',

        // --- File ---
        fileChosenMessage: '已选择文件',
        noFileChosenMessage: '未选择文件',
        fileSizeTypes: ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'],

        // --- Aria labels ---
        aria: {
          trueLabel: '是',
          falseLabel: '否',
          nullLabel: '未设置',
          star: '星',
          stars: '星',
          selectAll: '全选',
          unselectAll: '取消全选',
          close: '关闭',
          previous: '上一个',
          next: '下一个',
          navigation: '导航',
          scrollTop: '回到顶部',
          moveUp: '上移',
          moveTop: '置顶',
          moveDown: '下移',
          moveBottom: '置底',
          moveToTarget: '移动到目标',
          moveToSource: '移动到来源',
          moveAllToTarget: '全部移动到目标',
          moveAllToSource: '全部移动到来源',
          pageLabel: '第 {page} 页',
          firstPageLabel: '第一页',
          lastPageLabel: '最后一页',
          nextPageLabel: '下一页',
          prevPageLabel: '上一页',
          rowsPerPageLabel: '每页条数',
          jumpToPageDropdownLabel: '跳转到页',
          jumpToPageInputLabel: '输入页码跳转',
          selectRow: '选中行',
          unselectRow: '取消选中行',
          expandRow: '展开行',
          collapseRow: '收起行',
          showFilterMenu: '显示筛选菜单',
          hideFilterMenu: '隐藏筛选菜单',
          filterOperator: '筛选运算符',
          filterConstraint: '筛选条件',
          editRow: '编辑行',
          saveEdit: '保存编辑',
          cancelEdit: '取消编辑',
          listView: '列表视图',
          gridView: '网格视图',
          slide: '幻灯片',
          slideNumber: '第 {slideNumber} 张',
          zoomImage: '缩放图片',
          zoomIn: '放大',
          zoomOut: '缩小',
          rotateRight: '向右旋转',
          rotateLeft: '向左旋转',
          listLabel: '列表',
        },
      },
      theme: {
        preset: primevue_preset,
        options: {
          cssLayer: false,
          darkModeSelector: '.dark',
        },
      },
    },
  },
  colorMode: {
    fallback: settings.app.client.colorMode.fallback,
    globalName: '__NUXT_COLOR_MODE__',
    componentName: 'ColorScheme',
    classPrefix: '',
    classSuffix: '',
    storage: 'cookie',
    storageKey: settings.app.client.colorMode.cookieName,
  },
  legacy: {
    vite: {
      targets: production_browser_queries,
      modernPolyfills: true,
    },
  },
  app: {
    head: {
      title: 'Stupig 蠢猪小组 - 官方网站',
      htmlAttrs: {
        lang: 'zh-CN',
      },
      bodyAttrs: {
        id: style_root_id,
      },
      style: [
        { key: 'app-loading-mask-style', textContent: app_loading_mask_css },
      ],
      script: [
        { key: 'app-loading-mask-script', tagPosition: 'bodyOpen', textContent: app_loading_mask_script },
      ],
    },
  },
  css: [
    'primeicons/primeicons.css',
    'viewerjs/dist/viewer.css',
    '@/assets/css/global.css',
    '@/assets/css/primevue-overrides.css',
  ],
})
