import { defineKlankAgent } from '../../../../lib/spec';

// vmc/klank-coder points at deepseek/deepseek-v4.1-flash-1214, the cheapest model that does the work well. Its window is 128k.
export default defineKlankAgent({ name: 'coder', limits: { contextWindowTokens: 128_000 } });
