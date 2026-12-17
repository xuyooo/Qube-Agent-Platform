import { readFile, readdir } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const plugin = resolve(root, 'plugins/teamwork')
async function files(dir) {
  const entries = (await readdir(dir, { withFileTypes: true })).filter(
    (e) => !['node_modules', 'dist'].includes(e.name),
  )
  return (
    await Promise.all(
      entries.map((e) => (e.isDirectory() ? files(resolve(dir, e.name)) : [resolve(dir, e.name)])),
    )
  )
    .flat()
    .filter((p) => /\.[cm]?tsx?$/.test(p))
}
const paths = [
  ...(await files(resolve(plugin, 'contracts'))),
  ...(await files(resolve(plugin, 'server'))),
  ...(await files(resolve(plugin, 'web'))),
  ...(await files(resolve(root, 'internal/types'))),
]
const errors = []
for (const path of paths) {
  const source = ts.createSourceFile(
    path,
    await readFile(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  )
  const local = relative(root, path).replaceAll('\\', '/')
  function visit(node) {
    let spec
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) spec = node.moduleSpecifier
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      spec = node.argument.literal
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(source) === 'require')
    )
      spec = node.arguments[0]
    if (spec && ts.isStringLiteral(spec)) {
      const name = spec.text
      const target = name.startsWith('.')
        ? relative(root, resolve(dirname(path), name)).replaceAll('\\', '/')
        : name
      const inContracts = local.startsWith('plugins/teamwork/contracts/')
      const inCore = local.startsWith('internal/types/')
      const inPorts = local === 'plugins/teamwork/server/ports.ts'
      const inWeb = local.startsWith('plugins/teamwork/web/')
      const allowed = inCore
        ? target.startsWith('internal/types/') || name === 'zod' || name.startsWith('node:')
        : inPorts
          ? target.startsWith('plugins/teamwork/contracts/') || target.startsWith('internal/types/')
          : inContracts
            ? target.startsWith('plugins/teamwork/contracts/') ||
              target.startsWith('internal/types/') ||
              ['zod', 'react', 'pg', 'pg-boss'].includes(name)
            : inWeb
              ? target.startsWith('plugins/teamwork/web/') ||
                target.startsWith('plugins/teamwork/contracts/') ||
                target.startsWith('internal/types/') ||
                (!name.startsWith('.') && !name.startsWith('@/'))
              : !target.startsWith('web/src/') && !target.startsWith('control-plane/src/')
      if (!allowed || (inWeb && /^(node:|pg$|pg-boss$)/.test(name)))
        errors.push(`${local}: forbidden import ${name}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
if (errors.length) throw new Error(errors.join('\n'))
console.log(`Public import boundaries passed (${paths.length} source files)`)
