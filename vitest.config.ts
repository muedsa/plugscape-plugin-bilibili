import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // 测试会安装全局 mock 宿主并共享插件模块状态，按文件串行执行。
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
