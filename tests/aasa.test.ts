import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseAasa } from '../src/parse/aasa.js'
import { checkCrossPlatform } from '../src/rules/cross.js'
import { aasaPaths } from '../src/rules/ios.js'

test('an excluded component is not a path the app opens', () => {
  const { aasa } = parseAasa(
    JSON.stringify({
      applinks: {
        details: [
          {
            appIDs: ['ABCDE12345.com.example.sample'],
            components: [{ '/': '/admin/*', exclude: true }, { '/': '/item/*' }],
          },
          // the legacy spelling of the same exclusion
          { appID: 'ABCDE12345.com.example.sample', paths: ['NOT /admin/*'] },
        ],
      },
    }),
  )
  assert.ok(aasa)
  assert.deepEqual(aasaPaths(aasa), ['NOT /admin/*', '/item/*'])

  const domain = 'links.example.com'
  const [gap] = checkCrossPlatform(
    { domains: new Set([domain]), paths: new Map([[domain, aasaPaths(aasa)]]) },
    { domains: new Set([domain]), paths: new Map([[domain, ['/admin*', '/item*']]]) },
  )
  // Android opens /admin and iOS refuses it, which counting it as declared would hide
  assert.match(gap?.detail ?? '', /iOS only: !\/admin\*/)
  assert.match(gap?.detail ?? '', /Android only: \/admin\*/)
})
