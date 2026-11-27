import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('..', import.meta.url))
const shim = {
  name: 'host-react',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, args => ({ path: args.path, namespace: 'host-react' }))
    builder.onLoad({ filter: /.*/, namespace: 'host-react' }, args => ({
      contents: args.path === 'react/jsx-runtime'
        ? 'export const { jsx, jsxs, Fragment } = window.tos.ReactJSXRuntime'
        : 'export const { createElement, useEffect, useMemo, useRef, useState } = window.tos.React',
      loader: 'js',
    }))
  },
}

await build({
  absWorkingDir: dir,
  entryPoints: ['web/index.ts'],
  outfile: 'dist/teamwork.js',
  bundle: true,
  format: 'iife',
  target: ['es2022'],
  platform: 'browser',
  jsx: 'automatic',
  loader: { '.css': 'text' },
  plugins: [shim],
})
