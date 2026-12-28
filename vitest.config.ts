import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Several integration tests launch Chromium; limiting file concurrency avoids
    // exhausting the host's process/shared-memory limits during a full run.
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
  },
});
