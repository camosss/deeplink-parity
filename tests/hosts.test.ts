import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { networkSource, type WellKnownSource } from '../src/fetch/wellKnown.js'
import { run } from '../src/run.js'

async function project(t: TestContext, files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dlp-hosts-'))
  t.after(() => rm(root, { recursive: true }))
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}

const entitlements = (...entries: string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>com.apple.developer.associated-domains</key>
  <array>${entries.map((e) => `<string>${e}</string>`).join('')}</array>
</dict></plist>`

const manifest = (...hosts: string[]) => `<?xml version="1.0"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application><activity android:name=".Main">
    <intent-filter android:autoVerify="true">
      <action android:name="android.intent.action.VIEW"/>
      <category android:name="android.intent.category.BROWSABLE"/>
      ${hosts.map((h) => `<data android:scheme="https" android:host="${h}"/>`).join('\n')}
    </intent-filter>
  </activity></application>
</manifest>`

/** Answers 404 to everything and records which hosts were asked for */
function recordingSource() {
  const asked: string[] = []
  const answer = async (domain: string) => {
    asked.push(domain)
    return { url: domain, ok: false, status: 404, redirected: false }
  }
  const source: WellKnownSource = { aasa: answer, assetlinks: answer }
  return { source, asked }
}

// The three shapes below are how public iOS apps write a per-configuration domain
test('an entitlements build variable is unresolved, never fetched as a host', async (t) => {
  const root = await project(t, {
    'App/App.entitlements': entitlements(
      'applinks:$(APP_DOMAIN)',
      'applinks:links.${ENV}.example.com?mode=developer',
      'applinks:$(UL_HOSTNAME:default=app.example.com)',
      'applinks:literal.example.com',
    ),
  })
  const { source, asked } = recordingSource()
  const { findings, domains } = await run({ roots: [root], source })

  assert.deepEqual(asked, ['literal.example.com'])
  assert.deepEqual(domains, ['literal.example.com'])
  const unresolved = findings.filter((f) => f.rule === 'host-unresolved')
  assert.deepEqual(
    unresolved.map((f) => [f.severity, f.message]),
    [
      ['warn', 'Could not resolve host $(APP_DOMAIN)'],
      ['warn', 'Could not resolve host links.${ENV}.example.com'],
      ['warn', 'Could not resolve host $(UL_HOSTNAME:default=app.example.com)'],
    ],
  )
})

test('an app whose only domain is a build variable still gets reported', async (t) => {
  const root = await project(t, { 'App/App.entitlements': entitlements('applinks:$(APP_DOMAIN)') })
  const { source, asked } = recordingSource()
  const { findings } = await run({ roots: [root], source })

  assert.deepEqual(asked, [])
  assert.deepEqual(findings.map((f) => f.rule), ['host-unresolved'])
})

test('a manifest placeholder host is unresolved, never fetched as a host', async (t) => {
  const root = await project(t, {
    'app/build.gradle': 'android { defaultConfig { applicationId "com.example.app" } }',
    'app/src/main/AndroidManifest.xml': manifest('${hostName}', '*.${hostName}', 'literal.example.com'),
  })
  const { source, asked } = recordingSource()
  const { findings, domains } = await run({ roots: [root], source })

  assert.deepEqual(asked, ['literal.example.com'])
  assert.deepEqual(domains, ['literal.example.com'])
  assert.deepEqual(
    findings.filter((f) => f.rule === 'host-unresolved').map((f) => [f.severity, f.message]),
    [
      ['warn', 'Could not resolve host ${hostName}'],
      ['warn', 'Could not resolve host *.${hostName}'],
    ],
  )
})

test('a failed fetch names the cause, not just "fetch failed"', async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND gone.example.com') })
  }
  const res = await networkSource().aasa('gone.example.com')
  assert.equal(res.error, 'fetch failed: getaddrinfo ENOTFOUND gone.example.com')
})

test('hosts that differ only in case are the same domain', async (t) => {
  const root = await project(t, {
    'ios/App.entitlements': entitlements('applinks:Links.Example.com', 'applinks:links.example.com'),
    'app/src/main/AndroidManifest.xml': manifest('links.example.com', 'LINKS.example.com'),
  })
  const { source, asked } = recordingSource()
  const { findings, domains } = await run({ roots: [root], source })

  assert.deepEqual(domains, ['links.example.com'])
  // one AASA and one assetlinks request
  assert.deepEqual(asked, ['links.example.com', 'links.example.com'])
  assert.deepEqual(findings.filter((f) => f.rule === 'platform-domain-gap'), [])
})

const packagesByModule = async (root: string) => {
  const { source } = recordingSource()
  const { androidApps } = await run({ roots: [root], source })
  return Object.fromEntries(
    androidApps.map((a) => [a.manifestPath.split('/src/')[0].split('/').pop(), a.packageIds.sort()]),
  )
}

test('each app module is checked against its own applicationId', async (t) => {
  const root = await project(t, {
    'customer/build.gradle.kts': 'android { defaultConfig { applicationId = "com.example.customer" } }',
    'customer/src/main/AndroidManifest.xml': manifest('customer.example.com'),
    'driver/build.gradle.kts':
      'android { defaultConfig { applicationId = "com.example.driver" }\n' +
      'buildTypes { getByName("debug") { applicationIdSuffix = ".dev" } } }',
    'driver/src/main/AndroidManifest.xml': manifest('driver.example.com'),
  })
  assert.deepEqual(await packagesByModule(root), {
    customer: ['com.example.customer'],
    driver: ['com.example.driver', 'com.example.driver.dev'],
  })
})

// A library manifest is merged into whichever app depends on it, and an id can also be
// set from a shared build file, so neither may end up with no package to look for
test('a module without its own applicationId is checked against every app', async (t) => {
  const root = await project(t, {
    'build.gradle': 'subprojects { android { buildTypes { debug { applicationIdSuffix ".dev" } } } }',
    'app/build.gradle': 'android { defaultConfig { applicationId "com.example.app" } }',
    'app/src/main/AndroidManifest.xml': manifest('app.example.com'),
    'links/build.gradle': 'android { namespace "com.example.links" }',
    'links/src/main/AndroidManifest.xml': manifest('links.example.com'),
  })
  assert.deepEqual(await packagesByModule(root), {
    app: ['com.example.app', 'com.example.app.dev'],
    links: ['com.example.app', 'com.example.app.dev'],
  })
})
