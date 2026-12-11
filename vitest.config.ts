import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['server/tests/**/*.test.ts', 'src/**/*.test.ts'],
    globalSetup: ['server/tests/global-setup.ts'],
    // 整合測試共用同一個資料庫，檔案之間序列執行，避免互相汙染。
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
