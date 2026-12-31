import { startMemoryWatch } from '@/utils/memory';

export default defineNitroPlugin(() => {
  startMemoryWatch();
});
