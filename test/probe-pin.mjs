// Regression test for the pinned-origin read — no network required.
//
// The bug it locks down: `oneShot()` pins the TCP destination by overriding
// `lookup`. `lookup` only runs while a NEW socket is opened, and Node >= 19
// keeps the global agent alive, so the two CDN reads that always precede the
// origin read leave a pooled keep-alive socket for that host:port. The origin
// read then reuses it, `lookup` never runs, and the "origin" probe is in truth
// a third request to the CDN. Point it at an IP that does not exist and the
// probe still reports the file alive — which is exactly the failure that makes
// an origin probe worthless.
//
//   node test/probe-pin.mjs
//
// Part A proves the Node behaviour itself (so the guard is not vacuous on a
// runtime that fixed it), and Part B drives the plugin's own /probe route.

import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BOGUS = '192.0.2.1' // TEST-NET-1: routable on paper, dead in practice

// ── Part A: the Node mechanism ─────────────────────────────────────────────

function rawRead(url, options) {
  return new Promise((resolve) => {
    const req = request(url, options, (res) => {
      res.resume()
      res.on('end', () => resolve({ ok: true, status: res.statusCode }))
    })
    req.on('error', (error) => resolve({ ok: false, code: error.code || error.message }))
    req.setTimeout(4000, () => req.destroy(new Error('timeout')))
    req.end()
  })
}

const pinTo = (address) => (hostname, opts, callback) => {
  if (opts && opts.all) callback(null, [{ address, family: 4 }])
  else callback(null, address, 4)
}

const edge = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' })
  res.end('edge copy')
})
await new Promise((resolve) => edge.listen(0, '127.0.0.1', resolve))
const edgePort = edge.address().port
// `localhost` and not 127.0.0.1: a literal IP in the URL skips DNS entirely,
// so `lookup` would never be consulted even on a fresh socket.
const edgeUrl = `http://localhost:${edgePort}/file.bin`

await rawRead(edgeUrl, {})
await rawRead(edgeUrl, {})
const pooled = await rawRead(edgeUrl, { lookup: pinTo(BOGUS) })
const dedicated = await rawRead(edgeUrl, { lookup: pinTo(BOGUS), agent: false })

if (pooled.ok) {
  assert.equal(dedicated.ok, false, 'agent:false must really dial the pinned address')
  console.log('part A ok — pooled socket reproduced; agent:false forces the pinned dial')
} else {
  // A runtime that no longer pools the way Node 19+ does: the guard is moot,
  // but the plugin must still be correct. Say so rather than fail.
  console.log('part A skipped — this runtime does not reproduce the pooled-socket reuse')
}

// ── Part B: the plugin's own probe route ───────────────────────────────────

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-postman-pin-'))
const { apply } = await import(new URL('../index.js', import.meta.url).href)

const tools = []
const routes = []
const ctx = {
  effect(fn) {
    fn()
  },
  tools: { register: (tool) => (tools.push(tool), () => {}) },
  inject(_services, fn) {
    fn({
      effect: ctx.effect,
      webServer: { register: (route) => (routes.push(route), () => {}) },
    })
  },
}
apply(ctx)
assert.equal(routes.length, 1, 'route family registered')
const route = routes[0]

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value
    },
    writeHead(code, headers) {
      this.statusCode = code
      if (headers !== undefined) Object.assign(this.headers, headers)
    },
    end(body) {
      this.body = body
    },
  }
}

function fakeReq(payload) {
  const stream = Readable.from([Buffer.from(JSON.stringify(payload), 'utf8')])
  stream.method = 'POST'
  stream.url = '/api/dsh-postman-desktop/probe'
  stream.headers = { host: '127.0.0.1:52042', 'content-type': 'application/json' }
  return stream
}

const res = fakeRes()
await route.handler(
  fakeReq({ url: edgeUrl, originIp: BOGUS, timeoutMs: 1200 }),
  res,
)
assert.equal(res.statusCode, 200, 'probe route answered')

const { result } = JSON.parse(res.body)
assert.ok(result.plain.ok, 'the two CDN reads reached the edge')

// The whole point: a pinned read to a dead address must NOT come back healthy,
// no matter that a pooled socket for this host:port was sitting right there.
assert.equal(result.origin, null, 'origin read to a dead address reports failure, not a borrowed edge reply')
assert.match(result.originNote, /源站直连失败/, 'the failure is surfaced in originNote')
assert.ok(
  result.judge.verdict !== 'alive' || !result.judge.reasons.some((line) => line.includes('源站直连返回')),
  'the verdict is never justified by a phantom origin read',
)

// And the honest path still works: pin to the real address and it succeeds.
const res2 = fakeRes()
await route.handler(
  fakeReq({ url: edgeUrl, originIp: '127.0.0.1', timeoutMs: 3000 }),
  res2,
)
const second = JSON.parse(res2.body).result
assert.ok(second.origin && second.origin.ok, 'pinning to the live address still reads the origin')
assert.equal(second.originNote, '', 'a clean origin read needs no caveat')

edge.close()
console.log('part B ok — /probe pins the dial, refuses to borrow a pooled socket, and keeps the honest path working')
console.log('ok — origin probe pinning regression')
