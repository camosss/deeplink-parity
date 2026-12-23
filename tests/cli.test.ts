import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const cli = (...args: string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  })

const SAMPLE = [
  'fixtures/sample-cross',
  '--well-known',
  'fixtures/sample-cross/well-known',
]

const VALUE_FLAGS = [
  '--sha256',
  '--well-known',
  '--format',
  '--output',
  '--config',
  '--baseline',
  '--fail-on',
]

test('an option with no value is refused, not silently dropped', () => {
  for (const flag of VALUE_FLAGS) {
    const last = cli('fixtures/sample-cross', flag)
    assert.equal(last.status, 2, `${flag} at the end`)
    assert.match(last.stderr, new RegExp(`${flag} needs a value`))
  }
})

test('an option does not swallow the next flag as its value', () => {
  const res = cli(...SAMPLE, '--sha256', '--json')
  assert.equal(res.status, 2)
  assert.match(res.stderr, /--sha256 needs a value/)
})

// `--sha256 "$UNSET"` reaches the CLI as an empty string
test('an empty value counts as no value', () => {
  const res = cli(...SAMPLE, '--sha256', '')
  assert.equal(res.status, 2)
  assert.match(res.stderr, /--sha256 needs a value/)
})

test('--help lists every option the parser accepts', () => {
  const { stdout } = cli('--help')
  for (const flag of [...VALUE_FLAGS, '--print-routes', '--json', '--yes', '--version', '--help']) {
    assert.ok(stdout.includes(flag), `${flag} is missing from --help`)
  }
})
