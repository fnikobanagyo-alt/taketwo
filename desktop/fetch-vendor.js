// Downloads the three programs the downloadable app carries (uv, ffmpeg, ffprobe) into desktop/vendor/.
// Each URL is pinned to one release and its sha256 is checked, so the app can't ship a swapped file.
// Run by `npm run dist:release`; vendor/ is git-ignored.
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const FF = "https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1";  // FFmpeg 9.1, GPLv3 build, see NOTICE
const FILES = [
  { url: "https://github.com/astral-sh/uv/releases/download/0.13.4/uv-aarch64-apple-darwin.tar.gz", sha256: "e0b1d4743ce64c55d9f0f4a444afa6b81125680070ee04e853fcd0f6c1ebf8f1", pick: "uv" },
  { url: `${FF}/ffmpeg.zip`, sha256: "1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1", pick: "ffmpeg" },
  { url: `${FF}/ffprobe.zip`, sha256: "6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd", pick: "ffprobe" },
];
const VENDOR = path.join(__dirname, "vendor");
const STAMP = path.join(VENDOR, ".pinned");
const pinned = FILES.map((f) => f.sha256).join("\n");

function download(url, dest, hops = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { "User-Agent": "taketwo-fetch-vendor" } }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).href, dest, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`${url}: HTTP ${res.statusCode}`)); }
      const h = crypto.createHash("sha256");
      const out = fs.createWriteStream(dest);
      res.on("data", (d) => h.update(d));
      res.pipe(out);
      out.on("finish", () => resolve(h.digest("hex")));
      res.on("error", reject);
    }).on("error", reject);
  });
}

(async () => {
  if (fs.existsSync(STAMP) && fs.readFileSync(STAMP, "utf8") === pinned && FILES.every((f) => fs.existsSync(path.join(VENDOR, f.pick)))) return console.log("vendor/ is up to date");
  fs.rmSync(VENDOR, { recursive: true, force: true });
  fs.mkdirSync(VENDOR, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "taketwo-vendor-"));
  try {
    for (const f of FILES) {
      const file = path.join(tmp, path.basename(f.url));
      console.log("Downloading", f.url);
      const got = await download(f.url, file);
      if (got !== f.sha256) throw new Error(`${path.basename(f.url)} has sha256 ${got}, expected ${f.sha256}. Not using it.`);
      const dir = path.join(tmp, f.pick);
      fs.mkdirSync(dir);
      execFileSync("tar", ["-xf", file, "-C", dir]);  // macOS tar reads both .zip and .tar.gz
      const found = execFileSync("find", [dir, "-type", "f", "-name", f.pick]).toString().trim().split("\n")[0];
      if (!found) throw new Error(`${f.pick} not found in ${path.basename(f.url)}`);
      fs.copyFileSync(found, path.join(VENDOR, f.pick));
      fs.chmodSync(path.join(VENDOR, f.pick), 0o755);
    }
    fs.writeFileSync(STAMP, pinned);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error(e.message); process.exit(1); });
