import { config } from 'dotenv';
config();
export default defineNitroConfig({
  srcDir: 'server',
  compatibilityDate: '2025-03-05',
  minify: true,
  sourceMap: false,
  experimental: {
    asyncContext: true,
  },
  runtimeConfig: {
    cryptoSecret: process.env.CRYPTO_SECRET,
  },
});
