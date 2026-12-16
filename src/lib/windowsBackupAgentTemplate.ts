import JSZip from 'jszip';

export interface WindowsServicePackageOptions {
  websiteUrl: string;
  agentToken: string;
  defaultFolderPath: string;
  schoolNameEn?: string;
}

const BACKUP_SERVICE_MJS = `// School Local Computer Background Backup Service (Zero external dependencies - Node.js 18+)
// Saves year-wise ZIP backups directly to your local Windows Drive/Folder. Never stores backups in the cloud.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_FILE = path.join(__dirname, 'config.json');
const STATUS_FILE = path.join(__dirname, 'service-status.json');
const LOG_FILE = path.join(__dirname, 'service.log');

function logLine(msg) {
  const line = '[' + new Date().toISOString() + '] ' + msg + '\\n';
  try {
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {
    // ignore log write failure
  }
}

function readConfig() {
  const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
  return JSON.parse(raw);
}

function getDhakaParts(d = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = {};
  for (const p of fmt.formatToParts(d)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const hour = parts.hour === '24' ? '00' : (parts.hour || '00');
  return {
    year: parts.year,
    dateStr: parts.year + '-' + parts.month + '-' + parts.day,
    timeStr: hour + '-' + parts.minute + '-' + parts.second,
  };
}

// Pure Node.js CRC32 + PKZIP writer using zlib.deflateRawSync (no npm install required)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\\\/g, '/'), 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 6 });
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function writeStatus(patch) {
  let prev = {};
  try {
    if (fs.existsSync(STATUS_FILE)) {
      prev = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
    }
  } catch {
    prev = {};
  }
  const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
  fs.writeFileSync(STATUS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function hasTodayBackupInFolder(yearDir, dhakaDate) {
  if (!fs.existsSync(yearDir)) return '';
  const files = fs.readdirSync(yearDir);
  const hit = files.find((f) => f.endsWith('.zip') && f.includes('_' + dhakaDate + '_'));
  return hit ? path.join(yearDir, hit) : '';
}

let backupBusy = false;

async function runDailyBackupIfNeeded(force = false) {
  if (backupBusy) return { skipped: true, reason: 'busy' };
  backupBusy = true;
  try {
    const cfg = readConfig();
    const baseUrl = String(cfg.websiteUrl || '').replace(/\\/+$/, '');
    const token = String(cfg.agentToken || '').trim();
    const backupDir = String(cfg.backupFolder || '').trim();

    if (!baseUrl || !token || !backupDir) {
      throw new Error('Missing websiteUrl, agentToken, or backupFolder in config.json');
    }

    const dhaka = getDhakaParts();
    const year = dhaka.year;
    const yearDir = path.join(backupDir, year);
    fs.mkdirSync(yearDir, { recursive: true });

    const existingToday = hasTodayBackupInFolder(yearDir, dhaka.dateStr);
    if (existingToday && !force) {
      writeStatus({
        running: true,
        backupDir,
        lastBackupDate: dhaka.dateStr,
        lastBackupFile: path.basename(existingToday),
        lastCheckedAt: new Date().toISOString(),
        version: '1.0.0',
      });
      return { skipped: true, existing: existingToday };
    }

    logLine('Starting ' + (force ? 'forced' : 'automatic daily') + ' local backup for year ' + year);
    const exportResp = await fetch(baseUrl + '/api/admin/local-backup/export?year=' + encodeURIComponent(year), {
      headers: {
        'X-Backup-Agent-Token': token,
        Accept: 'application/json',
      },
    });
    if (!exportResp.ok) {
      const errTxt = await exportResp.text();
      throw new Error('Export failed (' + exportResp.status + '): ' + errTxt.slice(0, 200));
    }
    const payload = await exportResp.json();

    const entries = [];
    if (payload.settings) {
      entries.push({
        name: 'data/school_settings.json',
        data: JSON.stringify(payload.settings, null, 2),
      });
    }
    for (const [modKey, rows] of Object.entries(payload.modules || {})) {
      entries.push({
        name: 'data/' + modKey + '.json',
        data: JSON.stringify(rows || [], null, 2),
      });
    }

    const mediaAssets = Array.isArray(payload.mediaAssets) ? payload.mediaAssets : [];
    let mediaDownloaded = 0;
    let mediaFailed = 0;
    const mediaWarnings = [];
    const mediaMap = [];

    for (const asset of mediaAssets) {
      try {
        const mfUrl = baseUrl + '/api/admin/local-backup/media-fetch?url=' + encodeURIComponent(asset.url);
        const mResp = await fetch(mfUrl, {
          headers: { 'X-Backup-Agent-Token': token },
        });
        if (!mResp.ok) {
          mediaFailed += 1;
          mediaWarnings.push(asset.url + ' (HTTP ' + mResp.status + ')');
          continue;
        }
        const buf = Buffer.from(await mResp.arrayBuffer());
        entries.push({ name: asset.zipPath, data: buf });
        mediaMap.push({ ...asset, sizeBytes: buf.length });
        mediaDownloaded += 1;
      } catch (e) {
        mediaFailed += 1;
        mediaWarnings.push(asset.url + ' (' + (e?.message || 'fetch error') + ')');
      }
    }

    entries.push({
      name: 'data/media-map.json',
      data: JSON.stringify(mediaMap, null, 2),
    });

    const manifest = {
      format: 'school-local-backup-v1',
      zeroCloudStorage: true,
      year,
      reason: force ? 'manual' : 'windows_service',
      dhakaDate: payload.dhakaDate || dhaka.dateStr,
      dhakaTime: payload.dhakaTime || dhaka.timeStr,
      exportedAt: payload.exportedAt || new Date().toISOString(),
      exportedBy: payload.exportedBy || 'windows-service',
      schoolNameEn: payload.settings?.nameEn || '',
      schoolNameBn: payload.settings?.nameBn || '',
      counts: payload.counts || {},
      totalRecords: Number(payload.totalRecords || 0),
      mediaTotal: mediaAssets.length,
      mediaDownloaded,
      mediaFailed,
      mediaWarnings: mediaWarnings.slice(0, 50),
    };
    entries.unshift({
      name: 'manifest.json',
      data: JSON.stringify(manifest, null, 2),
    });

    const zipBuf = buildZipBuffer(entries);
    const fileName = 'auto-daily-' + year + '_' + manifest.dhakaDate + '_' + manifest.dhakaTime + '.zip';
    const outPath = path.join(yearDir, fileName);
    const tmpPath = outPath + '.tmp';
    fs.writeFileSync(tmpPath, zipBuf);
    fs.renameSync(tmpPath, outPath);

    const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
    writeStatus({
      running: true,
      backupDir,
      lastBackupDate: manifest.dhakaDate,
      lastBackupFile: fileName,
      lastBackupSha256: sha256,
      lastBackupSizeBytes: zipBuf.length,
      lastCheckedAt: new Date().toISOString(),
      version: '1.0.0',
      lastError: '',
    });
    logLine('Backup completed successfully: ' + outPath + ' (' + zipBuf.length + ' bytes)');
    return { ok: true, outPath, sizeBytes: zipBuf.length, sha256 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logLine('Backup error: ' + msg);
    writeStatus({
      running: true,
      lastCheckedAt: new Date().toISOString(),
      lastError: msg,
      version: '1.0.0',
    });
    return { ok: false, error: msg };
  } finally {
    backupBusy = false;
  }
}

function startLocalStatusServer(port = 47890) {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && req.url === '/status') {
      let status = { running: true, version: '1.0.0' };
      try {
        const cfg = readConfig();
        if (fs.existsSync(STATUS_FILE)) {
          status = { ...JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')), running: true, backupDir: cfg.backupFolder };
        } else {
          status.backupDir = cfg.backupFolder;
        }
      } catch {
        // fallback status
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === 'POST' && req.url === '/run-now') {
      const result = await runDailyBackupIfNeeded(true);
      res.writeHead(result.ok === false ? 500 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  server.on('error', (err) => {
    logLine('Status server error (maybe already running): ' + err.message);
  });
  server.listen(port, '127.0.0.1', () => {
    logLine('Local Windows Backup status server listening on http://127.0.0.1:' + port);
  });
}

const args = new Set(process.argv.slice(2));
if (args.has('--once')) {
  runDailyBackupIfNeeded(args.has('--force')).then((r) => {
    if (r.ok === false) process.exit(1);
    process.exit(0);
  });
} else {
  const cfg = (() => {
    try { return readConfig(); } catch { return {}; }
  })();
  const intervalMs = Math.max(15, Number(cfg.intervalMinutes || 60)) * 60 * 1000;
  startLocalStatusServer(Number(cfg.statusPort || 47890));
  void runDailyBackupIfNeeded(false);
  setInterval(() => {
    void runDailyBackupIfNeeded(false);
  }, intervalMs);
}
`;

const INSTALL_BAT = `@echo off
setlocal
cd /d "%~dp0"
echo ============================================================
echo   School Local Computer Background Backup Service Installer
echo   (Zero Cloud Backup - Direct Local Drive ZIP Storage)
echo ============================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js 18+ was not found on this Windows computer.
  echo Please install Node.js LTS from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

call "%~dp0configure-folder.bat" --if-empty
if %errorlevel% neq 0 (
  echo [CANCELLED] Backup folder selection was cancelled.
  pause
  exit /b 1
)

echo Creating silent VBScript launcher...
(
  echo Set WshShell = CreateObject("WScript.Shell"^)
  echo WshShell.Run "node ""%~dp0backup-service.mjs""", 0, False
) > "%~dp0launch-hidden.vbs"

echo Registering Windows Background Service (Task Scheduler)...
schtasks /Create /TN "SchoolLocalBackupDaemon" /TR "wscript.exe \"%~dp0launch-hidden.vbs\"" /SC ONLOGON /RL LIMITED /F >nul
schtasks /Create /TN "SchoolLocalBackupHourly" /TR "node \"%~dp0backup-service.mjs\" --once" /SC HOURLY /MO 1 /RL LIMITED /F >nul

echo Starting background service now...
start "" wscript.exe "%~dp0launch-hidden.vbs"
timeout /t 2 /nobreak >nul
node "%~dp0backup-service.mjs" --once

echo.
echo [SUCCESS] Windows Local Backup Background Service is installed and running!
echo Backups will be saved automatically to your chosen Drive/Folder even when the browser is closed.
pause
`;

const CONFIGURE_FOLDER_BAT = `@echo off
setlocal
cd /d "%~dp0"
set CHECK_EMPTY=%~1

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$cfgPath = Join-Path '%~dp0' 'config.json'; " ^
  "$cfg = Get-Content -Raw -Path $cfgPath | ConvertFrom-Json; " ^
  "if ('%CHECK_EMPTY%' -eq '--if-empty' -and $cfg.backupFolder -and (Test-Path $cfg.backupFolder)) { exit 0 }; " ^
  "Add-Type -AssemblyName System.Windows.Forms; " ^
  "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog; " ^
  "$dlg.Description = 'Select Local Drive & Folder for Automatic School ZIP Backups'; " ^
  "$dlg.ShowNewFolderButton = $true; " ^
  "if ($cfg.backupFolder) { $dlg.SelectedPath = $cfg.backupFolder }; " ^
  "if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { " ^
  "  $cfg.backupFolder = $dlg.SelectedPath; " ^
  "  $cfg | ConvertTo-Json -Depth 5 | Set-Content -Path $cfgPath -Encoding UTF8; " ^
  "  Write-Host ('Selected Backup Folder: ' + $cfg.backupFolder); " ^
  "  exit 0; " ^
  "} else { exit 1 }"
`;

const UNINSTALL_BAT = `@echo off
setlocal
echo Stopping and removing School Local Backup Background Service...
schtasks /Delete /TN "SchoolLocalBackupDaemon" /F >nul 2>nul
schtasks /Delete /TN "SchoolLocalBackupHourly" /F >nul 2>nul
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*backup-service.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>nul
echo Service removed cleanly. Your saved ZIP backups in your folder were NOT deleted.
pause
`;

const README_TXT = `SCHOOL LOCAL COMPUTER BACKUP - WINDOWS BACKGROUND SERVICE
===========================================================
This background service keeps your school backups saved as year-wise ZIP files
directly on your Windows Drive/Folder — even when your web browser is closed.
NO backup files are ever uploaded or stored in Cloudflare, Firebase Storage, GitHub, or any online drive.

SETUP STEPS (ONLY ONCE):
1. Extract this entire ZIP to a permanent folder on your computer (example: C:\\SchoolBackupAgent).
2. Double-click "install-background-service.bat".
3. A Windows Folder Picker will appear — choose any Drive & Folder where backups will be stored (example: D:\\SchoolBackups).
4. Done! The service will automatically save a daily ZIP backup under <Folder>\\<Year>\\...zip every day while Windows is on.

OTHER COMMANDS:
- Change backup Drive/Folder anytime: Double-click "configure-folder.bat"
- Uninstall background service: Double-click "uninstall-service.bat"
- Check logs: Open "service.log" in this folder.
`;

export async function buildWindowsServiceZipBlob(
  opts: WindowsServicePackageOptions
): Promise<Blob> {
  const zip = new JSZip();
  const folderName = 'school-local-backup-service';
  const root = zip.folder(folderName) || zip;

  const configObj = {
    websiteUrl: opts.websiteUrl.replace(/\/+$/, ''),
    agentToken: opts.agentToken,
    backupFolder: opts.defaultFolderPath || 'D:\\SchoolBackups',
    schoolNameEn: opts.schoolNameEn || 'School Management System',
    intervalMinutes: 60,
    statusPort: 47890,
  };

  root.file('config.json', JSON.stringify(configObj, null, 2));
  root.file('backup-service.mjs', BACKUP_SERVICE_MJS);
  root.file('install-background-service.bat', INSTALL_BAT.replace(/\n/g, '\r\n'));
  root.file('configure-folder.bat', CONFIGURE_FOLDER_BAT.replace(/\n/g, '\r\n'));
  root.file('uninstall-service.bat', UNINSTALL_BAT.replace(/\n/g, '\r\n'));
  root.file('README-WINDOWS-SERVICE.txt', README_TXT.replace(/\n/g, '\r\n'));

  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
