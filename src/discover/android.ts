import { readFile } from 'node:fs/promises'
import { dirname, sep } from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import {
  emptyIndex,
  indexProperties,
  indexResValues,
  indexStrings,
  resolveRef,
} from '../resolve/androidResources.js'
import type { AndroidApp, AndroidHost, UnresolvedHost } from '../types.js'
import { hasPlaceholder } from './placeholder.js'
import { displayPath, walk } from './walk.js'

const VIEW_ACTION = 'android.intent.action.VIEW'
const BROWSABLE = 'android.intent.category.BROWSABLE'

/** fast-xml-parser hands back a single object when an element occurs once. */
function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function attr(node: unknown, name: string): string | undefined {
  if (!node || typeof node !== 'object') return undefined
  const value = (node as Record<string, unknown>)[`@_${name}`]
  return typeof value === 'string' ? value : undefined
}

function collectIntentFilters(node: unknown, out: unknown[]) {
  if (!node || typeof node !== 'object') return
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key.startsWith('@_')) continue
    if (key === 'intent-filter') out.push(...asArray(value))
    else for (const child of asArray(value)) collectIntentFilters(child, out)
  }
}

interface GradleIds {
  dir: string
  bases: string[]
  suffixes: string[]
}

async function readGradleIds(path: string): Promise<GradleIds> {
  const src = await readFile(path, 'utf8')
  const all = (re: RegExp) => [...src.matchAll(re)].map((m) => m[1])
  return {
    dir: dirname(path),
    bases: all(/\bapplicationId\s*(?:=|\s)\s*["']([^"']+)["']/g),
    suffixes: all(/\bapplicationIdSuffix\s*(?:=|\s)\s*["']([^"']+)["']/g),
  }
}

/**
 * A build type or flavor can append to the base id with `applicationIdSuffix`, and the
 * dev variant is usually what a dev domain's assetlinks file names. Suffixes are applied
 * to every base id so that both `com.example` and `com.example.dev` count as ours.
 */
function withSuffixes(files: GradleIds[]): string[] {
  const bases = files.flatMap((f) => f.bases)
  const suffixes = files.flatMap((f) => f.suffixes)
  return [...new Set([...bases, ...bases.flatMap((b) => suffixes.map((s) => `${b}${s}`))])]
}

/**
 * The ids a manifest can ship under. A repository may hold several apps, and accepting
 * any of their ids would pass a domain whose assetlinks file names the wrong one, so an
 * app module answers for its own ids only.
 *
 * A module that sets no id of its own is a library merged into some app, or an app
 * configured from a shared build file. Which one is not visible here, so every id counts.
 */
function packageIdsFor(manifestPath: string, gradle: GradleIds[]): string[] {
  const enclosing = gradle.filter((g) => manifestPath.startsWith(g.dir + sep))
  const nearest = Math.max(...enclosing.map((g) => g.dir.length))
  const own = enclosing.filter((g) => g.dir.length === nearest)
  if (!own.some((g) => g.bases.length > 0)) return withSuffixes(gradle)

  const shared = gradle.filter((g) => g.bases.length === 0 && !own.includes(g))
  return withSuffixes([...own, ...shared])
}

export async function discoverAndroid(root: string): Promise<AndroidApp[]> {
  const manifests = (await walk(root, (n) => n === 'AndroidManifest.xml')).filter(
    // androidTest/debug manifests rarely declare shipping deep links
    (p) => !/src[\/\\](androidTest|test)[\/\\]/.test(p),
  )
  if (manifests.length === 0) return []

  const index = emptyIndex()
  const gradlePaths = await walk(root, (n) => n === 'build.gradle' || n === 'build.gradle.kts')
  await indexStrings(
    (await walk(root, (n) => n.endsWith('.xml'))).filter((p) => /res\/values[^/]*\//.test(p)),
    index,
  )
  await indexResValues(gradlePaths, index)
  await indexProperties(await walk(root, (n) => n.endsWith('.properties')), index)

  const gradle = await Promise.all(gradlePaths.map(readGradleIds))

  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' })
  const apps: AndroidApp[] = []

  for (const manifestPath of manifests) {
    const parsed = parser.parse(await readFile(manifestPath, 'utf8'))
    const filters: unknown[] = []
    collectIntentFilters(parsed, filters)

    const hosts = new Map<string, AndroidHost>()
    const unresolved: UnresolvedHost[] = []

    for (const filter of filters) {
      const node = filter as Record<string, unknown>
      const actions = asArray(node['action']).map((a) => attr(a, 'android:name'))
      const categories = asArray(node['category']).map((c) => attr(c, 'android:name'))
      if (!actions.includes(VIEW_ACTION)) continue
      if (!categories.includes(BROWSABLE)) continue

      const autoVerify = attr(node, 'android:autoVerify') === 'true'
      const dataNodes = asArray(node['data'])

      // scheme/host/path are declared across sibling <data> elements and merge per filter
      const schemes = new Set<string>()
      const paths = new Set<string>()
      const rawHosts: string[] = []

      for (const data of dataNodes) {
        for (const raw of [attr(data, 'android:scheme')].filter(Boolean) as string[]) {
          resolveRef(raw, index).values.forEach((v) => schemes.add(v))
        }
        for (const key of ['android:path', 'android:pathPrefix', 'android:pathPattern']) {
          const raw = attr(data, key)
          if (!raw) continue
          // a prefix implicitly matches everything below it; make that explicit so it
          // lines up with the glob style AASA uses
          const suffix = key === 'android:pathPrefix' ? '*' : ''
          resolveRef(raw, index).values.forEach((v) => paths.add(`${v}${suffix}`))
        }
        const rawHost = attr(data, 'android:host')
        if (rawHost) rawHosts.push(rawHost)
      }

      // Only http(s) filters are App Links. A custom scheme like `bitwarden://totp`
      // also carries a host, but it has no assetlinks counterpart and nothing to verify.
      if (!schemes.has('http') && !schemes.has('https')) continue

      for (const raw of rawHosts) {
        const resolution = resolveRef(raw, index)
        if (resolution.values.length === 0) {
          unresolved.push({ raw, reason: resolution.unresolved ?? 'resolution failed' })
          continue
        }
        for (const value of resolution.values) {
          if (hasPlaceholder(value)) {
            unresolved.push({ raw, reason: 'The value comes from a gradle manifest placeholder' })
            continue
          }
          const host = value.toLowerCase()
          const existing = hosts.get(host)
          if (existing) {
            existing.autoVerify ||= autoVerify
            schemes.forEach((s) => existing.schemes.includes(s) || existing.schemes.push(s))
            paths.forEach((p) => existing.paths.includes(p) || existing.paths.push(p))
          } else {
            hosts.set(host, {
              host,
              raw,
              schemes: [...schemes],
              paths: [...paths],
              autoVerify,
            })
          }
        }
      }
    }

    if (hosts.size === 0 && unresolved.length === 0) continue
    apps.push({
      manifestPath: displayPath(manifestPath),
      packageIds: packageIdsFor(manifestPath, gradle),
      hosts: [...hosts.values()],
      unresolved,
    })
  }
  return apps
}
