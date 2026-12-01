import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const plugin = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(plugin, '../..')
const selected = process.argv[2]
const consumers = selected ? [selected] : ['control-plane', 'web', 'scheduler']
for (const consumer of consumers) {
  if (!['control-plane', 'web', 'scheduler'].includes(consumer)) throw new Error('Invalid consumer')
  const dir = resolve(plugin, 'dist/consumer-checks', consumer)
  await mkdir(dir, { recursive: true })
  const source = `import { TaskStatusSchema } from '@qap/teamwork/contracts';
import type { TeamworkClient, WorkItem } from '@qap/teamwork/contracts';
${consumer === 'web' ? '' : "import type { Repos, ExecutionPort, AfsPort } from '@qap/teamwork/ports';"}
import '@qap/teamwork/${consumer === 'web' ? 'web' : consumer === 'scheduler' ? 'worker' : 'server'}';
export type Consumer = [TeamworkClient, WorkItem${consumer === 'web' ? '' : ', Repos, ExecutionPort, AfsPort'}];
${
  consumer === 'web'
    ? ''
    : `export async function verifyAfs(afs: AfsPort, operation: Parameters<AfsPort['verifyOperation']>[0], artifacts: Parameters<AfsPort['verifyArtifacts']>[0]) {
  return [await afs.verifyOperation(operation), await afs.verifyArtifacts(artifacts)];
}
export async function prepareThenDispatch(port: ExecutionPort, input: Parameters<ExecutionPort['prepare']>[0]) {
  const prepared = await port.prepare(input);
  const session: string = prepared.session_id;
  const instance: string = prepared.runtime_instance_id;
  const result = await port.dispatch({ ...input, execution_id: prepared.id });
  return { session, instance, result };
}`
}
export const states = TaskStatusSchema.options;
`
  await writeFile(resolve(dir, 'consumer.ts'), source)
  await writeFile(
    resolve(dir, 'tsconfig.json'),
    JSON.stringify(
      {
        extends: resolve(root, consumer, 'tsconfig.json'),
        compilerOptions: {
          noEmit: true,
          composite: false,
          incremental: false,
          ignoreDeprecations: '6.0',
          types: ['node'],
          typeRoots: [resolve(plugin, 'node_modules/@types')],
        },
        include: [
          resolve(dir, 'consumer.ts'),
          ...(consumer === 'web' ? [resolve(root, 'web/src/vite-env.d.ts')] : []),
        ],
        exclude: [],
      },
      null,
      2,
    ),
  )
  execFileSync(
    process.execPath,
    [resolve(plugin, 'node_modules/typescript/bin/tsc'), '-p', resolve(dir, 'tsconfig.json')],
    { stdio: 'inherit' },
  )
  const result = await build({
    entryPoints: [resolve(dir, 'consumer.ts')],
    bundle: true,
    platform: consumer === 'web' ? 'browser' : 'node',
    format: 'esm',
    outfile: resolve(dir, 'consumer.js'),
    tsconfig: resolve(dir, 'tsconfig.json'),
    ...(consumer === 'web'
      ? { external: ['react', 'react/jsx-runtime'], loader: { '.css': 'text' } }
      : {}),
    metafile: true,
  })
  if (
    consumer === 'web' &&
    Object.keys(result.metafile.inputs).some((p) => /node_modules[\\/](pg|pg-boss)[\\/]/.test(p))
  )
    throw new Error('Database dependency leaked to Web')
  console.log(`${consumer}: contract typecheck and bundle passed`)
}
