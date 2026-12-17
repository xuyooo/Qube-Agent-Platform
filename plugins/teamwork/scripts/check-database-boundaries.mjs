import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const localPath = (path) => relative(root, path).replaceAll('\\', '/')
const config = ts.readConfigFile(resolve(root, 'control-plane/tsconfig.json'), ts.sys.readFile)
const options = ts.parseJsonConfigFileContent(
  config.config,
  ts.sys,
  resolve(root, 'control-plane'),
).options

function inspect(path, text, mode) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const imports = []
  const errors = []
  const fail = (reason) => errors.push(`${localPath(path)}: ${reason}`)
  function visit(node) {
    let spec
    let typeOnly = false
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      spec = node.moduleSpecifier
      typeOnly =
        node.isTypeOnly ||
        node.importClause?.isTypeOnly ||
        (node.importClause?.namedBindings &&
          ts.isNamedImports(node.importClause.namedBindings) &&
          !node.importClause.name &&
          node.importClause.namedBindings.elements.every((e) => e.isTypeOnly))
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      spec = node.argument.literal
      typeOnly = true
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(source) === 'require')
    ) {
      spec = node.arguments[0]
      if (!spec || !ts.isStringLiteral(spec))
        fail('non-literal module loading is forbidden in database boundaries')
    }
    if (spec && ts.isStringLiteral(spec)) {
      const name = spec.text
      if (mode !== 'harness' && name === 'pg' && !typeOnly)
        fail('pg must be type-only; inject the connection')
      if (mode === 'migration' && !['node:fs', 'node:path', 'pg'].includes(name))
        fail('migration runner must remain dependency-isolated')
      const resolved = ts.resolveModuleName(name, path, options, ts.sys).resolvedModule
        ?.resolvedFileName
      if (
        resolved &&
        !resolved.includes('/node_modules/') &&
        !resolved.includes('\\node_modules\\')
      ) {
        if (localPath(resolved) === 'control-plane/src/services/db/pool.ts')
          fail('global pool import is forbidden, including transitive imports')
        else if (!localPath(resolved).startsWith('../')) imports.push(resolved)
      } else if (name.includes('services/db/pool')) fail('global pool alias is forbidden')
    }
    const access = node.getText(source)
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      /^process(?:\.env|\[['"]env['"]\])/.test(access)
    ) {
      const permittedSetupRead =
        mode === 'harness' &&
        localPath(path).endsWith('/test/teamwork/setup.ts') &&
        (access === 'process.env.TEST_DATABASE_URL' ||
          (access === 'process.env' &&
            node.parent.getText(source) === 'process.env.TEST_DATABASE_URL'))
      if (!permittedSetupRead) fail('environment lookup is forbidden; inject configuration')
    }
    if (mode === 'migration' && ts.isCallExpression(node) && access.startsWith('process.cwd('))
      fail('migration directory must be injected')
    if (
      mode !== 'harness' &&
      ts.isNewExpression(node) &&
      /(?:^|\.)Pool$/.test(node.expression.getText(source))
    )
      fail('new Pool is forbidden; inject pool/Tx')
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { imports, errors }
}

// Negative fixtures keep this gate from silently becoming an allow-all check.
const repoFixture = resolve(root, 'plugins/teamwork/server/db/example.ts')
for (const text of [
  "import pg from 'pg'; new pg.Pool()",
  'const url = process.env.DATABASE_URL',
  "import { pool } from '../../../../control-plane/src/services/db/pool.js'",
  'await import(process.env.MODULE)',
]) {
  assert.ok(inspect(repoFixture, text, 'repo').errors.length > 0)
}
assert.equal(
  inspect(
    repoFixture,
    "import type { Pool } from 'pg'; export const use = (pool: Pool) => pool.query('SELECT 1')",
    'repo',
  ).errors.length,
  0,
)
assert.ok(
  inspect(
    resolve(root, 'control-plane/src/services/db/migrations.ts'),
    'process.cwd()',
    'migration',
  ).errors.length > 0,
)

const setupFixture = resolve(root, 'control-plane/test/teamwork/setup.ts')
assert.ok(inspect(setupFixture, 'process.env.DATABASE_URL', 'harness').errors.length > 0)
assert.equal(inspect(setupFixture, 'process.env.TEST_DATABASE_URL', 'harness').errors.length, 0)

async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  return (
    await Promise.all(
      entries.map((e) => (e.isDirectory() ? files(resolve(dir, e.name)) : [resolve(dir, e.name)])),
    )
  )
    .flat()
    .filter((p) => p.endsWith('.ts') && !p.endsWith('.test.ts'))
}
const pending = [
  [resolve(root, 'control-plane/src/services/db/migrations.ts'), 'migration'],
  [resolve(root, 'control-plane/test/teamwork/db-harness.ts'), 'harness'],
  [resolve(root, 'control-plane/test/teamwork/setup.ts'), 'harness'],
  ...(await files(resolve(root, 'plugins/teamwork/server/db'))).map((p) => [p, 'repo']),
]
const visited = new Set()
const failures = []
while (pending.length) {
  const [path, mode] = pending.pop()
  const key = `${mode}:${path}`
  if (visited.has(key)) continue
  visited.add(key)
  const result = inspect(path, await readFile(path, 'utf8'), mode)
  failures.push(...result.errors)
  for (const dependency of result.imports) pending.push([dependency, mode])
}
if (failures.length) throw new Error(failures.join('\n'))
console.log(
  `Database injection boundaries passed (${visited.size} dependency nodes; 8 positive/negative checks)`,
)
