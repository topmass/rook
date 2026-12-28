import { spawnSync } from "node:child_process";
import { cp, mkdir, rename, rm, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const mobile = fileURLToPath(new URL("../", import.meta.url));
const repo = fileURLToPath(new URL("../../", import.meta.url));
const www = join(mobile, "www");
const preview = process.argv.length === 3 && process.argv[2] === "--preview";
if (process.argv.length !== (preview ? 3 : 2)) {
  throw new Error("Usage: node mobile/scripts/sync-web.mjs [--preview]");
}

function run(command, args, cwd = repo, capture = false) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
  return capture ? result.stdout.trim() : "";
}

if (preview && !process.env.ROOK_ANDROID_KEYSTORE_PROPS) {
  throw new Error("Source the Android toolchain env.sh before building a preview.");
}
function revisionForPreview() {
  if (run("git", ["status", "--porcelain", "--", "mobile", "phone"], repo, true)) {
    throw new Error("Commit Android and phone changes before staging a preview APK.");
  }
  return run("git", ["rev-parse", "--short", "HEAD"], repo, true);
}
const revision = preview ? revisionForPreview() : null;
await rm(www, { recursive: true, force: true });
await cp(join(repo, "phone"), www, {
  recursive: true,
  filter: async (source) => {
    const name = basename(source);
    return !name.startsWith(".") && name !== "sw.js" && name !== "__pycache__"
      && !name.endsWith(".py") && !(await lstat(source)).isSymbolicLink();
  },
});

if (preview) {
  run("pnpm", ["exec", "cap", "sync", "android"], mobile);
  const apk = join(mobile, "android/app/build/outputs/apk/preview/app-preview.apk");
  const capped = join(repo, "scripts/capped");
  run(capped, ["./gradlew", "--no-daemon", "assemblePreview"], join(mobile, "android"));
  run(capped, ["python3", "mobile/check.py", "--privacy", "--apk", apk]);
  if (revisionForPreview() !== revision) throw new Error("The preview commit changed during the build.");
  const directory = join(homedir(), "dropzone", "rook-apk");
  await mkdir(directory, { recursive: true });
  const output = join(directory, "Rook-preview-" + revision + ".apk");
  const staging = output + "." + process.pid + ".tmp";
  try {
    await cp(apk, staging, { force: false, errorOnExist: true });
    await rename(staging, output);
  } finally {
    await rm(staging, { force: true });
  }
  console.log(output);
}
