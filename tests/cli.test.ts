import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const cli = (...args: string[]) =>
  new Promise<{ status: number; stdout: string; stderr: string }>((done) => {
    const child = execFile(
      process.execPath,
      ['--import', 'tsx', 'src/cli.ts', ...args],
      { cwd: ROOT },
      (_, stdout, stderr) => done({ status: child.exitCode ?? -1, stdout, stderr }),
    )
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

test('an option with no value is refused, not silently dropped', async () => {
  const results = await Promise.all(VALUE_FLAGS.map((flag) => cli('fixtures/sample-cross', flag)))
  results.forEach((res, i) => {
    assert.equal(res.status, 2, `${VALUE_FLAGS[i]} at the end`)
    assert.match(res.stderr, new RegExp(`${VALUE_FLAGS[i]} needs a value`))
  })
})

test('an option does not swallow the next flag as its value', async () => {
  const res = await cli(...SAMPLE, '--sha256', '--json')
  assert.equal(res.status, 2)
  assert.match(res.stderr, /--sha256 needs a value/)
})

// `--sha256 "$UNSET"` reaches the CLI as an empty string
test('an empty value counts as no value', async () => {
  const res = await cli(...SAMPLE, '--sha256', '')
  assert.equal(res.status, 2)
  assert.match(res.stderr, /--sha256 needs a value/)
})

test('--help lists every option the parser accepts', async () => {
  const { stdout } = await cli('--help')
  for (const flag of [...VALUE_FLAGS, '--print-routes', '--json', '--yes', '--version', '--help']) {
    assert.ok(stdout.includes(flag), `${flag} is missing from --help`)
  }
})
