import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const plugin = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outfile = process.argv[2]
if (!outfile) throw new Error('Pass the consumer output path')
await build({
  stdin: {
    contents: `import { TaskStatusSchema } from './contracts/index.ts';
import { PluginGuardOutcomeSchema } from '../../internal/types/plugin-extensions.ts';
if (TaskStatusSchema.options.length !== 7 || !PluginGuardOutcomeSchema.parse({allowed:true}).allowed) throw new Error('Invalid contracts');
console.log('Teamwork production dependency load passed');`,
    resolveDir: plugin,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outfile,
})
