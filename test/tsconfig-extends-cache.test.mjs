// Regression test for TypeStrong/ts-loader#1804
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const webpack = require('webpack')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function compile(config) {
  return new Promise((resolve, reject) => {
    const compiler = webpack(config)
    compiler.run((err, stats) => {
      compiler.close(() => {
        if (err) reject(err)
        else resolve(stats)
      })
    })
  })
}

test('editing a tsconfig referenced via extends invalidates the webpack 5 filesystem cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-loader-extends-'))
  try {
    fs.mkdirSync(path.join(dir, 'src'))
    fs.writeFileSync(
      path.join(dir, 'tsconfig.base.json'),
      JSON.stringify({ compilerOptions: { strictNullChecks: false } })
    )
    fs.writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({
        extends: './tsconfig.base.json',
        compilerOptions: { target: 'ES2020', module: 'ESNext', skipLibCheck: true },
        include: ['src/**/*'],
      })
    )
    fs.writeFileSync(
      path.join(dir, 'src/index.ts'),
      'export const y: string = undefined;\nconsole.log(y);\n'
    )
    const config = {
      mode: 'development',
      devtool: false,
      context: dir,
      entry: './src/index.ts',
      resolve: { extensions: ['.ts', '.js'] },
      output: { path: path.join(dir, 'dist'), filename: 'bundle.js' },
      cache: { type: 'filesystem', cacheDirectory: path.join(dir, '.wp_cache') },
      module: {
        rules: [
          {
            test: /\.ts$/,
            loader: path.resolve('dist/index.js'),
            options: { configFile: path.join(dir, 'tsconfig.json') },
          },
        ],
      },
    }

    const warm = await compile(config)
    assert.equal(warm.hasErrors(), false, 'warm build should succeed with strictNullChecks false')

    await sleep(1500)
    fs.writeFileSync(
      path.join(dir, 'tsconfig.base.json'),
      JSON.stringify({ compilerOptions: { strictNullChecks: true } })
    )

    const rebuild = await compile(config)
    const messages = rebuild.toJson({ errors: true }).errors.map((e) => e.message).join('\n')
    assert.equal(
      rebuild.hasErrors(),
      true,
      'rebuild after enabling strictNullChecks in tsconfig.base.json should report TS2322, got success'
    )
    assert.match(messages, /TS2322/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
