import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const BUNDLE = "dist/main.js";
/** 弹幕描述集：由 proto/dm.proto 生成，打进插件包供 assets.readBytes 读取。 */
const PROTO_SOURCE = "proto/dm.proto";
const PROTO_OUTPUT = "dist/proto/dm.pb";

/** 通过命令行工具构建；避免在受限环境中使用会开启管道的 JS API。 */
function run(command, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      windowsHide: true,
    });
    child.on("error", (error) => {
      reject(
        new Error(
          `${label} 启动失败：${error.message}；请确认已安装并加入 PATH`,
        ),
      );
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} 退出码 ${code}`));
    });
  });
}

/** 运行 esbuild 并捕获输出，用于写文件被拦截时改由本脚本落盘。 */
function runEsbuild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const chunks = [];
    let stderr = "";
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      resolve({ code, output: Buffer.concat(chunks), stderr });
    });
  });
}

/** 打包入口文件：优先让 esbuild 直接写；被杀软/EDR 拦截时退回 stdout + 自行写盘。 */
async function buildBundle() {
  const cli = fileURLToPath(
    new URL("../node_modules/esbuild/bin/esbuild", import.meta.url),
  );
  const args = [
    cli,
    "src/index.ts",
    "--bundle",
    "--platform=browser",
    "--format=esm",
    "--target=es2020",
    "--charset=utf8",
    "--external:@plugscape/sdk",
    "--legal-comments=none",
  ];

  const direct = await runEsbuild([...args, `--outfile=${BUNDLE}`]);
  if (direct.code === 0) return;
  // 只有「写输出文件被拒绝」才走兜底，其它错误照常抛出。
  if (!/Access is denied|Failed to write to output file/i.test(direct.stderr)) {
    process.stderr.write(direct.stderr);
    throw new Error(`esbuild 退出码 ${direct.code}`);
  }

  const piped = await runEsbuild(args);
  if (piped.code !== 0) {
    process.stderr.write(piped.stderr);
    throw new Error(`esbuild 退出码 ${piped.code}`);
  }
  await mkdir("dist", { recursive: true });
  await writeFile(BUNDLE, piped.output);
  console.log("esbuild 无法直接写文件，已由构建脚本落盘");
}

/** 用 protoc 把 dm.proto 编成描述集，插件运行时交给宿主解析。 */
async function buildDescriptor() {
  await mkdir("dist/proto", { recursive: true });
  const args = [
    "--proto_path=proto",
    "--include_imports",
    `--descriptor_set_out=${PROTO_OUTPUT}`,
    PROTO_SOURCE,
  ];
  await run("protoc", args, "protoc");
}

await buildBundle();

await buildDescriptor();
await mkdir("dist", { recursive: true });

await Promise.all([
  copyFile("plugin.json", "dist/plugin.json"),
  copyFile("LICENSE", "dist/LICENSE"),
]);

if (!existsSync(BUNDLE)) {
  throw new Error(`缺少构建产物 ${BUNDLE}`);
}

const manifest = JSON.parse(await readFile("dist/plugin.json", "utf8"));
const entry = manifest.entry ?? "main.js";
if (!existsSync(`dist/${entry}`)) {
  throw new Error(`清单入口 dist/${entry} 不存在`);
}

const size = (await readFile(BUNDLE)).byteLength;
const descriptor = await stat(PROTO_OUTPUT);
console.log(
  `已构建 ${BUNDLE}（${size} 字节）与 ${PROTO_OUTPUT}（${descriptor.size} 字节），插件版本 ${manifest.version}`,
);
