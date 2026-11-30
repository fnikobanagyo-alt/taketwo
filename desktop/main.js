// TakeTwo (formerly VoiceForge) desktop shell: owns the window, starts/stops the local engine.
const { app, BrowserWindow, Menu, dialog, nativeTheme, session, shell, systemPreferences } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");

// 8765 and 8766 are often held by other local servers. The engine takes the first free port from here.
const PREFERRED_PORT = Number(process.env.TAKETWO_PORT_BASE) || 8766;  // the override is for tests
let PORT = PREFERRED_PORT;
let ORIGIN = `http://127.0.0.1:${PORT}`;
// Developer mode: config.json (written by `npm run dist` / `npm start`) names the checkout to run.
// Without it this is the downloadable app: the engine is installed under HOME_DIR by backend/app/install.py.
let CONFIG = null;
try { CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8")); } catch { /* installed app */ }
const INSTALLED = !CONFIG;
const ROOT = CONFIG && CONFIG.root; // the project folder (backend, frontend, data)
const HOME_DIR = process.env.TAKETWO_HOME || path.join(os.homedir(), "Library", "Application Support", "TakeTwo Engine");
const LIBRARY = process.env.TAKETWO_DATA || path.join(path.dirname(HOME_DIR), "TakeTwo Library");  // never inside engine/
const LOG_DIR = process.env.TAKETWO_HOME ? path.join(HOME_DIR, "logs") : path.join(os.homedir(), "Library", "Logs", "TakeTwo");
const VENDOR = app.isPackaged ? path.join(process.resourcesPath, "vendor") : path.join(__dirname, "vendor");  // uv, ffmpeg, ffprobe
const INSTALL_PY = app.isPackaged ? path.join(process.resourcesPath, "install.py") : path.join(__dirname, "..", "backend", "app", "install.py");
// A test copy gets its own profile, so its single-instance lock doesn't collide with the real app.
if (process.env.TAKETWO_HOME) app.setPath("userData", path.join(HOME_DIR, "userdata"));

let win = null;
let server = null; // child process we started (null if we attached to a running one)
let quitting = false;

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function get(pathname, timeout = 1500) {
  return new Promise((resolve) => {
    const req = http.get(ORIGIN + pathname, { timeout }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => { try { resolve({ ok: res.statusCode === 200, json: JSON.parse(body) }); } catch { resolve({ ok: res.statusCode === 200 }); } });
    });
    req.on("error", () => resolve({ ok: false }));
    req.on("timeout", () => { req.destroy(); resolve({ ok: false }); });
  });
}

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}

async function choosePort() {
  for (let p = PREFERRED_PORT; p < PREFERRED_PORT + 20; p++) if (await portFree(p)) return p;
  throw new Error("No free local port from 8766 to 8785. Close other local servers, then start TakeTwo again.");
}

// Only TakeTwo's own engine counts: another server answering 200 on the same port must not pass.
async function engineUp() {
  const r = await get("/api/health");
  return r.ok && r.json?.ok === true;
}

function onSplash(fn, ...args) {  // calls a function of splash.html; does nothing once the app itself is loaded
  if (win && !win.isDestroyed()) win.webContents.executeJavaScript(`window.${fn} && window.${fn}(${args.map((a) => JSON.stringify(a)).join(",")})`).catch(() => {});
}
function splash(status, error = false) { onSplash("setStatus", status, error); }

function startServer() {
  const py = path.join(ROOT, "backend", ".venv", "bin", "python");
  if (!fs.existsSync(py)) throw new Error(`Engine not installed at ${ROOT}. Run start.sh once to set it up.`);
  if (!fs.existsSync(path.join(ROOT, "frontend", "dist", "index.html"))) throw new Error("Interface not built. Run start.sh once.");
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const log = fs.openSync(path.join(LOG_DIR, "engine.log"), "a");
  const env = {
    ...process.env,
    PATH: [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH || "/usr/bin:/bin"].join(":"),
    PYTHONUNBUFFERED: "1",
  };
  server = spawn(py, ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(PORT), "--log-level", "warning"], {
    cwd: path.join(ROOT, "backend"), env, stdio: ["ignore", log, log],
  });
  server.on("exit", (code) => {
    server = null;
    if (!quitting) splash(`The engine stopped unexpectedly (code ${code}). See ~/Library/Logs/TakeTwo/engine.log`, true);
  });
}

// Runs backend/app/install.py with the bundled uv (no Python, git or Homebrew needed on this Mac).
function installer(args, onLine) {
  return new Promise((resolve) => {
    const uv = path.join(VENDOR, "uv");
    const p = spawn(uv, ["run", "--no-project", "--python", "3.11", INSTALL_PY, ...args], { env: { ...process.env, TAKETWO_HOME: HOME_DIR, TAKETWO_UV: uv } });
    let out = "";
    const lines = (stream, keep) => { let buf = ""; stream.on("data", (d) => { buf += d; const parts = buf.split("\n"); buf = parts.pop(); for (const l of parts) { if (keep) out += l + "\n"; if (l.trim() && onLine) onLine(l.trim()); } }); };
    lines(p.stdout, true); lines(p.stderr, false);
    p.on("error", (e) => resolve({ code: -1, out: "", error: e.message }));
    p.on("close", (code) => resolve({ code, out }));
  });
}

async function installerJson(cmd) {
  const r = await installer([cmd]);
  try { return JSON.parse(r.out.trim().split("\n").pop()); } catch { return null; }
}

function startInstalledServer(st) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const log = fs.openSync(path.join(LOG_DIR, "engine.log"), "a");
  const env = {
    ...process.env, PYTHONUNBUFFERED: "1",
    PATH: [VENDOR, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),  // our ffmpeg first
    TAKETWO_INSTALLED: "1", TAKETWO_DATA: LIBRARY, TAKETWO_HOME: HOME_DIR, TAKETWO_UV: path.join(VENDOR, "uv"),
  };
  server = spawn(st.python, ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(PORT), "--log-level", "warning"], {
    cwd: path.join(HOME_DIR, "engine", st.current, "backend"), env, stdio: ["ignore", log, log],
  });
  server.on("exit", (code) => { server = null; if (!quitting && !booting) recover(code); });
}

async function waitHealthy() {
  for (let i = 0; i < 120; i++) {
    if (await engineUp()) return true;
    if (!server) return false;  // it already exited
    await new Promise((r) => setTimeout(r, 500));
    if (i === 10) splash("Loading audio libraries…");
  }
  return false;
}

// Installed app: first install if needed, then start the current engine. One that doesn't start is put on the
// `bad` list and the previous one is started instead (a restart after an update uses the same path).
async function launchInstalled() {
  let st = await installerJson("status");
  if (!st || !st.current) {
    splash("Setting up TakeTwo (about 1 GB, once)…");
    onSplash("setStep", "python");  // `uv run --python 3.11` fetches Python before install.py prints anything
    try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch {}  // a log that can't be written must not stop the install
    const logFile = path.join(LOG_DIR, "engine.log");
    const log = fs.createWriteStream(logFile, { flags: "a" });
    log.on("error", () => {});
    let last = "";
    const r = await installer(["first-install"], (l) => {
      log.write(l + "\n");
      const phase = l.match(/^@@phase (\w+)$/);
      if (phase) onSplash("setStep", phase[1]);
      else if (!l.startsWith("@@")) { last = l; onSplash("setLog", l); }
    });
    log.end();
    st = await installerJson("status");
    if (!st || !st.current) throw new Error(`TakeTwo couldn't finish setting up. ${last || r.error || ""}\nCheck your connection and open TakeTwo again.\nLog: ${logFile}`);
    onSplash("finishSteps");
  }
  let rolledBack = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    splash("Starting the voice engine…");
    PORT = await choosePort();
    ORIGIN = `http://127.0.0.1:${PORT}`;
    startInstalledServer(st);
    if (await waitHealthy()) return rolledBack;
    if (server) { const s = server; server = null; s.kill("SIGTERM"); }
    const r = await installerJson("rollback");
    if (!r || !r.rolled_back_to) throw new Error("The engine didn't start. See the engine log (Help menu).");
    rolledBack = true;
    st = await installerJson("status");
  }
  throw new Error("The engine didn't start. See the engine log (Help menu).");
}

let booting = false;
async function recover() {  // the engine stopped on its own: if it had just been updated, go back to the one before
  booting = true;
  try {
    const st = await installerJson("status");
    let pre = false;  // it died while on trial (just updated): go straight back, don't start it again
    if (st && st.trial && st.trial === st.current) { const r = await installerJson("rollback"); pre = !!(r && r.rolled_back_to); }
    const rolled = (await launchInstalled()) || pre;
    if (win && !win.isDestroyed()) await win.loadURL(`${ORIGIN}/#/home`);
    if (rolled && win) dialog.showMessageBox(win, { type: "info", message: "TakeTwo went back to the previous version", detail: "The newest update didn't start on this Mac. It won't be offered again." });
  } catch (e) { splash(e.message, true); } finally { booting = false; }
}

async function bootInstalled() {
  booting = true;
  try {
    const rolled = await launchInstalled();
    await win.loadURL(`${ORIGIN}/#/home`);
    if (rolled) dialog.showMessageBox(win, { type: "info", message: "TakeTwo went back to the previous version", detail: "The newest update didn't start on this Mac. It won't be offered again." });
  } catch (e) { splash(e.message, true); } finally { booting = false; }
}

async function boot() {
  if (INSTALLED) return bootInstalled();  // never attaches to another engine that happens to be running
  let up = await engineUp();
  if (!up) {
    splash("Starting the voice engine…");
    try {
      PORT = await choosePort();
      ORIGIN = `http://127.0.0.1:${PORT}`;
      startServer();
    } catch (e) { splash(e.message, true); return; }
    for (let i = 0; i < 120 && !up; i++) {
      await new Promise((r) => setTimeout(r, 500));
      up = await engineUp();
      if (i === 10) splash("Loading audio libraries…");
      if (i === 40) splash("Almost there…");
    }
  }
  if (!up) return splash("The engine didn't start. See ~/Library/Logs/TakeTwo/engine.log", true);
  await win.loadURL(`${ORIGIN}/#/home`);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 1100, minHeight: 700,
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 18 },
    vibrancy: "sidebar", visualEffectState: "followWindow", backgroundColor: "#00000000", transparent: false,
    show: false, title: "TakeTwo",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, spellcheck: true },
  });
  win.loadFile(path.join(__dirname, "splash.html"));
  win.once("ready-to-show", () => win.show());
  win.webContents.once("did-finish-load", boot);

  // external links -> default browser; keep the app on our origin
  win.webContents.setWindowOpenHandler(({ url }) => { if (!url.startsWith(ORIGIN)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(ORIGIN) && !url.startsWith("file://")) { e.preventDefault(); shell.openExternal(url); }
  });
  win.on("close", async (e) => {
    if (quitting) return;
    e.preventDefault();
    if (await confirmQuit()) { quitting = true; app.quit(); }
  });
}

async function confirmQuit() {
  const st = await get("/api/status");
  const r = st.json && st.json.running;
  if (!r || !server) return true;
  const { response } = await dialog.showMessageBox(win, {
    type: "warning", buttons: ["Quit", "Keep working"], defaultId: 1, cancelId: 1,
    message: "A job is still running",
    detail: `${r.label}: ${r.message || ""}\n\nIf you quit now it pauses. Open TakeTwo again and press Resume in History to finish it.`,
  });
  return response === 0;
}

function menu() {
  const tpl = [
    { role: "appMenu" },
    { role: "fileMenu" },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Home", accelerator: "CmdOrCtrl+1", click: () => win && win.loadURL(`${ORIGIN}/#/home`) },
        { label: "Text to Speech", accelerator: "CmdOrCtrl+2", click: () => win && win.loadURL(`${ORIGIN}/#/speech`) },
        { label: "Voices", accelerator: "CmdOrCtrl+3", click: () => win && win.loadURL(`${ORIGIN}/#/voices`) },
        { label: "History", accelerator: "CmdOrCtrl+4", click: () => win && win.loadURL(`${ORIGIN}/#/history`) },
        { type: "separator" },
        { role: "reload" }, { role: "toggleDevTools" }, { type: "separator" },
        { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    { role: "help", submenu: [{ label: "Open data folder", click: () => shell.openPath(INSTALLED ? LIBRARY : path.join(ROOT, "data")) }, { label: "Open engine log", click: () => shell.openPath(path.join(LOG_DIR, "engine.log")) }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

app.whenReady().then(async () => {
  nativeTheme.themeSource = "system";
  menu();
  // microphone for in-app recording (local origin only)
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === "media" && wc.getURL().startsWith(ORIGIN)));
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => perm === "media" && (origin || "").startsWith(ORIGIN));
  if (systemPreferences.getMediaAccessStatus("microphone") === "not-determined") systemPreferences.askForMediaAccess("microphone").catch(() => {});
  // Downloads go straight to ~/Downloads/TakeTwo and are revealed (highlighted) in Finder.
  session.defaultSession.on("will-download", (_e, item) => {
    const dir = path.join(app.getPath("downloads"), "TakeTwo");
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(item.getFilename());
    const base = path.basename(item.getFilename(), ext);
    let target = path.join(dir, item.getFilename());
    for (let n = 2; fs.existsSync(target); n++) target = path.join(dir, `${base} (${n})${ext}`);
    item.setSavePath(target);
    item.once("done", (_ev, state) => {
      if (state === "completed") {
        shell.showItemInFolder(target);
        if (win && !win.isDestroyed()) win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent("vf-downloaded", { detail: ${JSON.stringify(path.basename(target))} }))`).catch(() => {});
      } else if (win && !win.isDestroyed()) {
        dialog.showMessageBox(win, { type: "error", message: "Download failed", detail: `${item.getFilename()} could not be saved (${state}).` });
      }
    });
  });
  createWindow();
});

app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
app.on("window-all-closed", () => app.quit());
app.on("before-quit", async (e) => {
  if (!quitting) {
    e.preventDefault();
    if (await confirmQuit()) { quitting = true; app.quit(); }
    return;
  }
  if (server) { try { server.kill("SIGTERM"); } catch { /* already gone */ } }
});
