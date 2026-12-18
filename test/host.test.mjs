/**
 * dsh-better-session —— Host 半契约测试
 *
 * 运行：node test/host.test.mjs
 * 以当前 DSH 的 Host API（credentials.resolve / webServer.register /
 * llm-pi-ai/request-headers）驱动真实插件模块，外部网络只由本测试桩回答。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const GATEWAY = 'http://gateway.better-session.test'
const DEEPSEEK_BALANCE = 'https://api.deepseek.com/user/balance'

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function installGatewayStub() {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    calls.push(url.href)
    if (url.href === DEEPSEEK_BALANCE) {
      assert.equal(init?.headers?.Authorization, 'Bearer test-only-placeholder')
      return response({
        is_available: true,
        balance_infos: [{ currency: 'CNY', total_balance: '42.16', granted_balance: '2.00', topped_up_balance: '40.16' }],
      })
    }
    if (url.href === `${GATEWAY}/plugin/dsh/credit.json`) {
      return response({
        ok: true,
        balance: { remaining: 1574.79, used: 12.5, granted: 20 },
        checkin: { checkedIn: true },
        snapshotAt: '2026-12-18T02:20:00.000Z',
      })
    }
    if (url.href === `${GATEWAY}/plugin/dsh/provider.json`) {
      return response({
        ok: true,
        profile: { displayName: 'Trae CN', models: [{ id: 'glm-5.3-flash', name: 'GLM-5.3-Flash' }] },
      })
    }
    if (url.href.startsWith(`${GATEWAY}/api/usage/turn?`)) {
      assert.equal(url.searchParams.get('marginMs'), '0')
      return response({ ok: true, credits: 0.35, requests: 1, unsettled: 0, pending: false })
    }
    if (url.href.startsWith(`${GATEWAY}/api/usage/session?`)) {
      assert.equal(url.searchParams.get('session'), 'session-1')
      return response({ ok: true, credits: 0.37, pending: false })
    }
    throw new Error(`unexpected fetch: ${url.href}`)
  }
  return { calls, restore: () => { globalThis.fetch = originalFetch } }
}

function invoke(route, { method = 'GET', url = route.path, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const written = { headers: {}, status: 0 }
    const res = {
      writeHead(status, responseHeaders = {}) {
        written.status = status
        written.headers = responseHeaders
        return res
      },
      end(chunk = '') {
        resolve({ status: written.status, headers: written.headers, body: JSON.parse(chunk) })
        return res
      },
    }
    try {
      Promise.resolve(route.handler({ method, url, headers }, res)).catch(reject)
    } catch (error) {
      reject(error)
    }
  })
}

test('Host apply 在 DSH 0.3 契约下注册状态、Trae 代理并注入请求头', async () => {
  const originalHome = process.env.DSH_HOME
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-better-session-host-'))
  await writeFile(path.join(home, 'trae-companion.json'), JSON.stringify({ gatewayURL: GATEWAY }))
  process.env.DSH_HOME = home
  const stub = installGatewayStub()
  try {
    const mod = await import(`${new URL('../lib/index.js', import.meta.url).href}?host-test=${Date.now()}`)
    assert.equal(mod.name, 'dsh-better-session')
    assert.deepEqual(mod.inject, ['webServer'])

    const routes = new Map()
    const listeners = new Map()
    const disposers = []
    const credentials = {
      async resolve(ref) {
        assert.equal(ref, 'DEEPSEEK_API_KEY')
        return { value: 'test-only-placeholder', source: 'file' }
      },
    }
    const ctx = {
      on(name, listener) {
        listeners.set(name, listener)
        return () => { listeners.delete(name) }
      },
      effect(setup) {
        const dispose = setup()
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      },
      get(name) {
        if (name === 'credentials') return credentials
        return undefined
      },
      webServer: {
        register(route) {
          assert.equal(route.kind, 'exact')
          routes.set(route.path, route)
          return () => { routes.delete(route.path) }
        },
      },
    }

    mod.apply(ctx)
    assert.deepEqual([...routes.keys()].sort(), [
      '/plugins/better-session/state',
      '/plugins/better-session/trae-catalog',
      '/plugins/better-session/trae-usage',
    ])

    const headerListener = listeners.get('llm-pi-ai/request-headers')
    assert.equal(typeof headerListener, 'function')
    const traeHeaders = new Headers()
    let nextCalled = 0
    const returned = headerListener(
      { provider: 'trae', model: 'glm-5.3-flash', sessionId: 'session-1', purpose: 'conversation' },
      traeHeaders,
      () => { nextCalled += 1; return traeHeaders },
    )
    assert.equal(nextCalled, 1)
    assert.equal(returned, traeHeaders)
    assert.equal(traeHeaders.get('x-dsh-session'), 'session-1')
    assert.equal(traeHeaders.get('x-dsh-purpose'), 'conversation')
    const deepseekHeaders = new Headers()
    headerListener({ provider: 'deepseek-official', sessionId: 'session-1' }, deepseekHeaders, () => deepseekHeaders)
    assert.equal(deepseekHeaders.get('x-dsh-session'), null)

    const state = await invoke(routes.get('/plugins/better-session/state'), {
      headers: { host: '127.0.0.1:54218' },
    })
    assert.equal(state.status, 200)
    assert.equal(state.body.ok, true)
    assert.equal(state.body.api.ok, true)
    assert.equal(state.body.api.totalBalance, 42.16)
    assert.equal(state.body.account, null)
    assert.equal(state.body.trae.ok, true)
    assert.equal(state.body.trae.remaining, 1574.79)
    assert.equal(typeof state.body.peak.isPeak, 'boolean')
    assert.ok(state.body.peak.nextChangeAt === null || Number.isFinite(state.body.peak.nextChangeAt))

    const crossOrigin = await invoke(routes.get('/plugins/better-session/state'), {
      headers: { host: '127.0.0.1:54218', origin: 'http://evil.example' },
    })
    assert.equal(crossOrigin.status, 403)
    const post = await invoke(routes.get('/plugins/better-session/state'), { method: 'POST' })
    assert.equal(post.status, 405)

    const windowed = await invoke(routes.get('/plugins/better-session/trae-usage'), {
      url: '/plugins/better-session/trae-usage?start=1000&end=2000&marginMs=0',
    })
    assert.equal(windowed.status, 200)
    assert.equal(windowed.body.credits, 0.35)
    assert.equal(windowed.body.pending, false)
    const session = await invoke(routes.get('/plugins/better-session/trae-usage'), {
      url: '/plugins/better-session/trae-usage?session=session-1',
    })
    assert.equal(session.body.credits, 0.37)
    const badWindow = await invoke(routes.get('/plugins/better-session/trae-usage'), {
      url: '/plugins/better-session/trae-usage?start=2000&end=1000',
    })
    assert.equal(badWindow.status, 400)
    const tooWide = await invoke(routes.get('/plugins/better-session/trae-usage'), {
      url: '/plugins/better-session/trae-usage?start=1000&end=21601001',
    })
    assert.equal(tooWide.status, 400)
    const badSession = await invoke(routes.get('/plugins/better-session/trae-usage'), {
      url: '/plugins/better-session/trae-usage?session=%3Cscript%3E',
    })
    assert.equal(badSession.status, 400)

    const catalog = await invoke(routes.get('/plugins/better-session/trae-catalog'))
    assert.equal(catalog.status, 200)
    assert.equal(catalog.body.provider, 'Trae CN')
    assert.equal(catalog.body.models['glm-5.3-flash'], 'GLM-5.3-Flash')

    for (const dispose of disposers) dispose()
    assert.equal(routes.has('/plugins/better-session/state'), false)
  } finally {
    stub.restore()
    if (originalHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalHome
    await rm(home, { recursive: true, force: true })
  }
})
