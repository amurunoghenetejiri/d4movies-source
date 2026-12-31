import { join } from 'path';
import pkg from './package.json';

const preset = process.env.NITRO_PRESET || 'node-server';
const node = preset.startsWith('node');

export default defineNitroConfig({
  compatibilityDate: '2025-04-20',
  preset,
  srcDir: './src',
  plugins: node ? ['./node/egress-guard', './node/crash-guard', './node/memory'] : [],
  runtimeConfig: {
    version: pkg.version,
  },
  alias: {
    '@': join(__dirname, 'src'),
  },
  errorHandler: '@/error',
});
