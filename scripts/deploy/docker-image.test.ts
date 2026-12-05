import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// These checks guard packaging contracts that cannot be reached through a module entry point.
const root = resolve(import.meta.dirname, '../..')

function read(relative: string) {
  return readFileSync(resolve(root, relative), 'utf-8')
}

describe('镜像自带的运行期配置注入', () => {
  it('binds every development dependency port to loopback', () => {
    const services = parse(read('docker-compose.dev.yml')).services as Record<string, { ports?: string[] }>
    for (const name of ['mysql', 'emqx', 'phpmyadmin']) {
      const ports = services[name]?.ports
      expect(ports?.length, name).toBeGreaterThan(0)
      for (const port of ports ?? [])
        expect(port, name).toMatch(/^127\.0\.0\.1:/)
    }
    expect(services).not.toHaveProperty('redis')
  })

  it('生产 MQTT 镜像复用开发初始化入口和仓库 ACL', () => {
    const dockerfile = read('Dockerfile')
    expect(dockerfile).toContain('FROM emqx/emqx:6.2.2 AS mqtt')
    expect(dockerfile).toContain('COPY --chown=emqx:emqx emqx-acl.conf /opt/emqx/etc/acl.conf')
    expect(dockerfile).toContain('COPY --chown=emqx:emqx scripts/dev/emqx-entrypoint.sh /opt/emqx/etc/stupig-entrypoint.sh')
    expect(dockerfile).toContain('ENTRYPOINT ["/bin/sh", "/opt/emqx/etc/production-entrypoint.sh"]')
    expect(read('scripts/deploy/emqx-entrypoint.sh')).toContain('exec /bin/sh /opt/emqx/etc/stupig-entrypoint.sh "$@"')
  })

  it('生产 Compose 自带隔离持久化 broker，应用等待其凭据健康检查', () => {
    const compose = parse(read('docker-compose.yml'))
    const broker = compose.services.emqx
    // eslint-disable-next-line no-template-curly-in-string -- Compose expands this literal placeholder, not JavaScript.
    expect(compose.services.app.image).toBe('${APP_IMAGE:?APP_IMAGE is required}')
    // eslint-disable-next-line no-template-curly-in-string -- Compose expands this literal parameter expression.
    expect(broker.image).toBe('${MQTT_IMAGE:?MQTT_IMAGE is required}')
    // eslint-disable-next-line no-template-curly-in-string -- Preserve Compose's literal default-value expression.
    expect(broker.ports).toEqual(['127.0.0.1:${MQTT_WS_PORT:-8085}:8083', '127.0.0.1:${MQTT_DRAFT_WS_PORT:-8086}:8086'])
    expect(broker.networks).toEqual(['mqtt'])
    expect(compose.networks.mqtt.driver).toBe('bridge')
    expect(compose.networks.mqtt.internal).not.toBe(true)
    expect(broker.volumes).toEqual(['mqtt-data:/opt/emqx/data', 'mqtt-log:/opt/emqx/log'])
    expect(broker.healthcheck.test).toEqual(['CMD', '/bin/sh', '/opt/emqx/etc/production-entrypoint.sh', '--healthcheck'])
    expect(broker.environment.EMQX_DASHBOARD__LISTENERS__HTTP__BIND).toBe('0')
    expect(broker.environment.EMQX_LISTENERS__SSL__DEFAULT__ENABLE).toBe('false')
    expect(broker.environment.EMQX_LISTENERS__WSS__DEFAULT__ENABLE).toBe('false')
    expect(compose.services.app.environment).toMatchObject({ MQTT_HOST: 'emqx', MQTT_TCP_PORT: 1883 })
    expect(compose.services.app.depends_on.emqx.condition).toBe('service_healthy')
  })

  it('入口脚本直接透传命令，不再派生配置别名', () => {
    const script = read('docker-entrypoint.sh')

    expect(script).not.toMatch(/export |MQTT_WEB_URL/)
    // 作为入口执行时必须透传 CMD，否则迁移与服务都跑不起来
    expect(script).toMatch(/exec "\$@"/)
  })

  it('cI 构建生产 MQTT 镜像并启用真实权限与持久化验证', () => {
    const workflow = parse(read('.github/workflows/check.yml'))
    const steps = workflow.jobs.mqtt.steps
    const build = steps.find((step: { name?: string }) => step.name === 'Build production MQTT image')
    const verify = steps.find((step: { name?: string }) => step.name === 'Verify production MQTT permissions and persistence')

    expect(build.run).toBe('docker build --target mqtt -t stupig-mqtt-ci:local .')
    expect(verify.env.STUPIG_EMQX_IMAGE).toBe('stupig-mqtt-ci:local')
    expect(verify.run).toBe('pnpm exec vitest run --project tools scripts/deploy/emqx.integration.test.ts')
  })

  it('dockerfile 把运行时 YAML 与入口脚本装进镜像', () => {
    const dockerfile = read('Dockerfile')

    expect(dockerfile).toMatch(/^COPY config \.\/config$/m)
    expect(dockerfile).toMatch(/^COPY docker-entrypoint\.sh /m)
    // Windows 工作区检出的是 CRLF，#!/bin/sh\r 会让容器直接起不来，必须在镜像里剥掉；
    // 同理要补可执行位（Windows 检出没有）
    expect(dockerfile).toMatch(/^RUN sed -i 's\/\\r\$\/\/' .*docker-entrypoint\.sh && chmod \+x .*docker-entrypoint\.sh$/m)
    expect(dockerfile).toMatch(/^ENTRYPOINT \["\/usr\/local\/bin\/docker-entrypoint\.sh"\]$/m)
  })

  it('镜像打包统一迁移入口与原生图片运行时，执行时不依赖源码和 tsx', () => {
    const build = JSON.parse(read('package.json')).scripts['maintenance:build'] as string
    expect(read('Dockerfile')).toMatch(/^RUN pnpm maintenance:build$/m)
    expect(read('Dockerfile')).toMatch(/^COPY --from=build \/app\/\.output \.\/\.output$/m)
    expect(build).toContain('tsx --tsconfig scripts/tsconfig.json scripts/migration/maintenance-build.ts')
    expect(read('scripts/migration/maintenance-build.ts')).toContain('await build_maintenance()')
    expect(read('scripts/migration/build.ts')).toContain('\'migrate.mjs\': \'migration/cli.ts\'')
    expect(read('scripts/migration/build.ts')).toContain('await package_native_runtime(output)')
  })

  it('compose 不再重复承担注入，避免与镜像两处走岔', () => {
    // 注释里提到变量名是为了说明"不需要在这里映射"，所以只钉映射行本身
    expect(read('docker-compose.yml')).not.toMatch(/^\s+MQTT_WEB_URL:/m)
    expect(read('docker-compose.dev.yml')).not.toMatch(/^\s+MQTT_WEB_URL:/m)
  })

  it('开发 MQTT 浏览器免认证且普通连接只能订阅', () => {
    const environment = parse(read('docker-compose.dev.yml')).services.emqx.environment
    expect(environment.EMQX_LISTENERS__TCP__DEFAULT__ENABLE_AUTHN).toBe('true')
    expect(environment.EMQX_LISTENERS__WS__DEFAULT__ENABLE_AUTHN).toBe('false')
    expect(environment.EMQX_LISTENERS__TCP__DEFAULT__ZONE).toBe('default')
    expect(environment.EMQX_LISTENERS__WS__DEFAULT__ZONE).toBe('default')
    expect(environment.EMQX_ZONES).toBeUndefined()
    expect(environment.EMQX_MQTT__CLIENT_ATTRS_INIT).toBeUndefined()
    expect(environment.EMQX_AUTHENTICATION__1__BACKEND).toBe('built_in_database')
    expect(environment.EMQX_AUTHORIZATION__NO_MATCH).toBe('deny')
    const acl = read('emqx-acl.conf')
    expect(acl.split(/\r?\n/).filter(line => line.trim() && ! line.startsWith('%%'))).toEqual([
      '{allow, all, subscribe, ["stupig/sync/#"]}.',
      '{deny, all}.',
    ])
  })

  it('开发 EMQX 启动时从环境生成超级发布账号并交回原镜像入口', () => {
    const emqx = parse(read('docker-compose.dev.yml')).services.emqx
    expect(emqx.environment.MQTT_USERNAME).toContain('${MQTT_USERNAME:?')
    expect(emqx.environment.MQTT_PASSWORD).toContain('${MQTT_PASSWORD:?')
    expect(emqx.environment.EMQX_AUTHENTICATION__1__BOOTSTRAP_TYPE).toBe('plain')
    expect(emqx.environment.EMQX_AUTHENTICATION__1__BOOTSTRAP_FILE).toBe('/opt/emqx/etc/dev-auth-bootstrap.json')
    expect(emqx.entrypoint).toEqual(['/bin/sh', '/opt/emqx/etc/dev-entrypoint.sh'])
    expect(emqx.command).toEqual(['/opt/emqx/bin/emqx', 'foreground'])
    expect(emqx.volumes).toContain('./scripts/dev/emqx-entrypoint.sh:/opt/emqx/etc/dev-entrypoint.sh:ro')
    const script = read('scripts/dev/emqx-entrypoint.sh')
    expect(script).not.toContain('\r')
    expect(script).toContain('umask 077')
    expect(script).toContain('\\"is_superuser\\":true')
    expect(script).toContain('> "$EMQX_AUTHENTICATION__1__BOOTSTRAP_FILE"')
    expect(script).toContain('exec /usr/bin/docker-entrypoint.sh "$@"')
  })
})

// 2026-10-09 事故的教训：镜像里一个字节的改动（连注释都算）可以让容器启动即失败，
// 而 CD 只报"部署成功"、站点静默 502 了很久。下面这些不变量只能读源码断言 ——
// 它们要么横跨镜像与服务器两份文件（compose 由 CD 送到服务器，本地看仓库这份永远是对的，
// 送不对或换不到位只在线上暴露），要么是"健康门必须真的接在某处"的接线。真实的判定行为由
// scripts/deploy/remote.test.ts 用替身 docker 跑真实脚本覆盖。
describe('部署的健康检查与自愈接线', () => {
  it('镜像自带探 /api/hooks/healthz 的 HEALTHCHECK，且运行时读 PORT', () => {
    const dockerfile = read('Dockerfile')

    expect(dockerfile).toMatch(/^HEALTHCHECK /m)
    expect(dockerfile).toMatch(/127\.0\.0\.1:'\+\(process\.env\.PORT\|\|3042\)\+'\/api\/hooks\/healthz'/)
    // 写死端口的话，用 APP_PORT 换端口部署的机器会永远 unhealthy
    expect(dockerfile).not.toMatch(/HEALTHCHECK[^\n]*3042\/api\/hooks\/healthz/)
    // 启动前要跑迁移，start-period 太短会把慢启动误判成不健康
    expect(dockerfile).toMatch(/HEALTHCHECK[^\n]*--start-period=/)
  })

  it('compose 探 /api/hooks/healthz（不是 /），并保留自愈所需的 restart 策略', () => {
    const app = parse(read('docker-compose.yml')).services.app

    // `/` 的 200 说明不了数据库可用：SSR 渲染外壳成功也会是 200
    expect(app.healthcheck.test).toEqual(['CMD', 'node', '-e', expect.stringMatching(/^fetch\("http:\/\/127\.0\.0\.1:\$\{APP_PORT\}\/api\/hooks\/healthz"\)/)])
    expect(app.healthcheck.test[3]).not.toMatch(/fetch\("http:\/\/127\.0\.0\.1:\$\{APP_PORT\}\/"\)/)
    // 容器崩了要能自己起来；没有这一行，"自愈"只剩健康门那半
    expect(app.restart).toBe('unless-stopped')
  })

  it('部署把远端序列交给 scripts/deploy/remote.sh 执行', () => {
    // 内联在 workflow 里的 SSH 命令谁也测不了；脚本可以在本地跑（见其同名测试）
    expect(read('.github/workflows/deploy.yml')).toMatch(/cat scripts\/deploy\/remote\.sh/)
  })

  it('只有 Check 成功后才部署，并部署同一个 commit', () => {
    const workflow = parse(read('.github/workflows/deploy.yml'))

    expect(workflow.on.workflow_run).toEqual({ workflows: ['Check'], types: ['completed'], branches: ['main'] })
    // fork 的默认分支也叫 main，仅靠 branches 过滤挡不住 fork PR 的成功 Check；
    // 部署只接受本仓库 push 触发的 Check run。
    expect(workflow.jobs.publish.if).toBe(
      'github.event.workflow_run.conclusion == \'success\''
      + ' && github.event.workflow_run.event == \'push\''
      + ' && github.event.workflow_run.head_repository.full_name == github.repository',
    )
    expect(workflow.jobs.publish.steps[0].with.ref).toBe('$' + '{{ github.event.workflow_run.head_sha }}')
  })

  it('.env.prod 由 CD 解密推送，服务器上不构建它', () => {
    const workflow = parse(read('.github/workflows/deploy.yml'))
    const deploy_step = workflow.jobs.deploy.steps.find((step: { name?: string }) => step.name === 'Deploy to server')
    const decrypt_step = workflow.jobs.deploy.steps.find((step: { name?: string }) => step.name === 'Decrypt production environment')

    expect(decrypt_step.env.ENV_PASSPHRASE).toBe('$' + '{{ secrets.ENV_PASSPHRASE }}')
    expect(decrypt_step.run).toContain('gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 --decrypt')
    expect(decrypt_step.run).toContain('--output .env.prod .env.prod.gpg')
    expect(deploy_step.run).toContain('sh scripts/deploy/stage-env.sh .env.prod.runtime')
    // 服务器端只剩闸门，不再跑 build-env
    expect(read('scripts/deploy/remote.sh')).not.toMatch(/build-env/)
  })

  it('远端脚本按 compose 的服务名解析容器，不写死容器名', () => {
    const script = read('scripts/deploy/remote.sh')

    // 服务器上的 compose 会被 CD 覆盖成仓库这份，但容器名仍由 compose 里有没有
    // container_name 决定。写死名字 → docker inspect 报 No such container → 健康门
    // 永远看不到容器、回滚锚点也是空的：2026-10-09 第一次上线就踩了这个。
    // eslint-disable-next-line no-template-curly-in-string -- The shell expands this literal parameter expression.
    expect(script).toContain('compose ps -q "${1:-$SERVICE}"')
    expect(script).toContain('docker compose --env-file "$active_env_file" "$@"')
    expect(script).not.toMatch(/^CONTAINER=/m)
  })

  it('仓库的 compose 送到服务器，旧的那份留成备份', () => {
    const workflow = read('.github/workflows/deploy.yml')
    const script = read('scripts/deploy/remote.sh')

    // 这份文件以前只存在于服务器上，于是悄悄漂移（探针探 /、缺 container_name），
    // 而仓库里那份看着是好的 —— 现在仓库这份必须是唯一来源。
    expect(workflow).toMatch(/scp[^\n]*docker-compose\.yml/)
    expect(workflow).toMatch(/docker-compose\.yml\.incoming/)
    // 两份候选配置换入后联合校验；失败时恢复旧文件
    expect(script).toMatch(/compose config -q/)
    expect(script).toContain('cp -p "$previous_env_file" .env.prod.bak')
    expect(script).toMatch(/cp -p docker-compose\.yml docker-compose\.yml\.bak/)
  })

  it('cI 环境变量提供配置加载所需的显式数据库标识', () => {
    // MYSQL_USER / MYSQL_DATABASE 不再有默认值，CI 缺了它们时 check 与 migrations 都会直接挂
    const environment = parse(read('.github/workflows/check.yml')).env
    expect(environment.MYSQL_HOST).toBeDefined()
    expect(environment.MYSQL_PORT).toBeDefined()
    expect(environment.MYSQL_USER).toBeDefined()
    expect(environment.MYSQL_DATABASE).toBeDefined()
    expect(environment.MYSQL_PASSWORD).toBeDefined()
  })
})
