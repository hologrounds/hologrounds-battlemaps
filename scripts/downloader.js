import { MODULE_ID, SETTINGS } from "./constants.js";

const R2_CONCURRENCY = 5;

const MIME_BY_EXT = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".ogg": "audio/ogg",
  ".json": "application/json",
};

/**
 * Determine the active Foundry storage target (The Forge, S3, or local User Data).
 */
export function resolveStorageTarget() {
  if (
    typeof globalThis.ForgeVTT !== "undefined" &&
    globalThis.ForgeVTT?.active &&
    typeof globalThis.ForgeVTT_FilePicker !== "undefined"
  ) {
    return {
      mode: "forge",
      source: "forgevtt",
      picker: globalThis.ForgeVTT_FilePicker,
      uploadBody: {},
      uploadConcurrency: 1,
    };
  }

  const FilePickerClass = foundry.applications.apps.FilePicker.implementation;
  const s3Buckets = game.data?.files?.s3?.buckets;
  if (Array.isArray(s3Buckets) && s3Buckets.length > 0) {
    return {
      mode: "s3",
      source: "s3",
      picker: FilePickerClass,
      uploadBody: { bucket: s3Buckets[0] },
      uploadConcurrency: 2,
    };
  }

  return {
    mode: "data",
    source: "data",
    picker: FilePickerClass,
    uploadBody: {},
    uploadConcurrency: 2,
  };
}

/**
 * Return sanitized download root folder relative to Foundry storage.
 * @returns {string}
 */
export function getDownloadRoot() {
  const raw = String(game.settings.get(MODULE_ID, SETTINGS.DOWNLOAD_PATH) || "hologrounds_maps");
  const clean = raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return clean || "hologrounds_maps";
}

/**
 * Resolve target directory, filename, and canonical default scene.json path for a signed R2 file.
 * @param {object} item
 * @param {string} downloadRoot
 */
export function resolveFileTarget(item, downloadRoot) {
  const r2Key = String(item.r2Key || "").replace(/^\/+/, "");
  const parts = r2Key.split("/");
  const fileName = parts.pop();
  const subDir = parts.join("/");
  const targetDir = subDir ? `${downloadRoot}/${subDir}` : downloadRoot;
  const defaultPath = item.path || `hologrounds_maps/${r2Key}`;
  return { r2Key, fileName, targetDir, defaultPath };
}

function guessMimeType(fileName) {
  const idx = fileName.lastIndexOf(".");
  const ext = idx >= 0 ? fileName.slice(idx).toLowerCase() : "";
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

/**
 * Ensure directory tree exists in Foundry storage, ignoring already-existing folders.
 */
async function ensureDirectoryTree(target, dirPath, createdCache) {
  if (!dirPath || createdCache.has(dirPath)) return;
  if (target.mode === "forge") {
    createdCache.add(dirPath);
    return;
  }

  const segments = dirPath.split("/").filter(Boolean);
  let cur = "";
  for (const seg of segments) {
    cur = cur ? `${cur}/${seg}` : seg;
    if (createdCache.has(cur)) continue;
    try {
      await target.picker.browse(target.source, cur, target.uploadBody);
      createdCache.add(cur);
    } catch {
      try {
        await target.picker.createDirectory(target.source, cur, target.uploadBody);
      } catch (err) {
        const msg = String(err?.message || "").toLowerCase();
        if (!msg.includes("exist")) {
          // Non-fatal: upload may still succeed if parent already exists
        }
      }
      createdCache.add(cur);
    }
  }
}

/**
 * List existing files in target directories so already-uploaded maps/audio can be skipped cleanly.
 * @returns {Promise<Map<string, Map<string, string>>>} dirPath -> Map<fileName, serverPath>
 */
async function indexExistingFiles(target, dirPaths) {
  const index = new Map();
  for (const dir of dirPaths) {
    const fileMap = new Map();
    try {
      const res = await target.picker.browse(target.source, dir, target.uploadBody);
      for (const filePath of res?.files || []) {
        const clean = decodeURIComponent(String(filePath).split("?")[0]);
        const name = clean.split("/").pop();
        if (name) fileMap.set(name, filePath);
      }
    } catch {
      // Directory doesn't exist yet
    }
    index.set(dir, fileMap);
  }
  return index;
}

/**
 * Upload a single File object to Foundry storage with 413 diagnostics and single transient retry.
 */
async function uploadOneWithRetry(target, targetDir, fileObj, createdCache, signal) {
  await ensureDirectoryTree(target, targetDir, createdCache);

  for (let attempt = 1; attempt <= 2; attempt++) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    let response;
    try {
      response = await target.picker.upload(
        target.source,
        targetDir,
        fileObj,
        target.uploadBody,
        { notify: false },
      );
    } catch (err) {
      const msg = String(err?.message || err || "");
      const is413 = err?.code === 413 || err?.status === 413 || /413|too large/i.test(msg);
      if (is413) {
        const e = new Error(`HTTP 413 Request Entity Too Large (${fileObj.name})`);
        e.is413 = true;
        throw e;
      }
      if (attempt === 2) throw err;
      continue;
    }

    if (response && response.path) {
      return response.path;
    }

    // FilePicker.upload catches HttpError(413) internally and returns undefined
    if (response === undefined && fileObj.size > 4 * 1024 * 1024) {
      const e = new Error(`Upload rejected — likely 413 body size limit (${fileObj.name})`);
      e.is413 = true;
      throw e;
    }

    if (attempt === 2) {
      throw new Error(`Upload failed for ${fileObj.name}`);
    }
  }
  throw new Error(`Upload failed for ${fileObj.name}`);
}

/**
 * Stream files from presigned R2 URLs (up to 5 parallel) into Foundry upload workers (1–2 parallel).
 * Skips files already present on the Foundry server.
 *
 * @param {object} params
 * @param {Array} params.files - Signed file entries (excluding `scene` JSON which is fetched directly)
 * @param {AbortSignal} [params.signal]
 * @param {(progress: object) => void} [params.onProgress]
 * @returns {Promise<{ pathMap: Map<string,string>, skipped: number, uploaded: number, failed: Array, cancelled: boolean, storageMode: string }>}
 */
export async function downloadAndUploadAssets({ files, signal, onProgress }) {
  const target = resolveStorageTarget();
  const downloadRoot = getDownloadRoot();
  const pathMap = new Map();
  const failed = [];
  let skipped = 0;
  let uploaded = 0;
  let cancelled = false;

  const prepared = files.map((item) => ({
    item,
    ...resolveFileTarget(item, downloadRoot),
  }));

  const uniqueDirs = [...new Set(prepared.map((p) => p.targetDir))];
  onProgress?.({
    phase: "checking",
    completed: 0,
    total: prepared.length,
    currentFile: "",
  });

  const existingByDir = await indexExistingFiles(target, uniqueDirs);
  const queue = [];

  for (const entry of prepared) {
    const dirFiles = existingByDir.get(entry.targetDir);
    const existingPath = dirFiles?.get(entry.fileName);
    if (existingPath) {
      pathMap.set(entry.defaultPath, existingPath);
      skipped += 1;
    } else {
      queue.push(entry);
    }
  }

  const totalWork = queue.length;
  if (totalWork === 0) {
    return {
      pathMap,
      skipped,
      uploaded: 0,
      failed: [],
      cancelled: false,
      storageMode: target.mode,
    };
  }

  const createdCache = new Set();
  const readyToUpload = [];
  let downloadedCount = 0;
  let finishedCount = 0;
  let downloadsDone = false;
  let uploadWakeup = null;

  const wakeUploaders = () => {
    if (uploadWakeup) {
      const fn = uploadWakeup;
      uploadWakeup = null;
      fn();
    }
  };

  const report = (phase, currentFile = "") => {
    onProgress?.({
      phase,
      completed: finishedCount,
      downloaded: downloadedCount,
      total: totalWork,
      skipped,
      currentFile,
    });
  };

  report("downloading");

  // Producer pool: download from R2 in up to 5 concurrent streams
  let dlIdx = 0;
  const downloadWorker = async () => {
    while (dlIdx < queue.length) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const entry = queue[dlIdx++];
      report("downloading", entry.fileName);
      try {
        const resp = await fetch(entry.item.url, { signal });
        if (!resp.ok) {
          throw new Error(`Cloud HTTP ${resp.status}`);
        }
        const blob = await resp.blob();
        const fileObj = new File([blob], entry.fileName, {
          type: guessMimeType(entry.fileName),
        });
        downloadedCount += 1;
        readyToUpload.push({ entry, fileObj });
        wakeUploaders();
      } catch (err) {
        if (err?.name === "AbortError" || signal?.aborted) {
          cancelled = true;
          break;
        }
        finishedCount += 1;
        failed.push({
          item: entry.item,
          fileName: entry.fileName,
          error: err.message || "Download failed",
          is413: false,
        });
        report("downloading", entry.fileName);
      }
    }
  };

  // Consumer pool: gentle upload into Foundry (1–2 streams)
  const uploadWorker = async () => {
    while (true) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const next = readyToUpload.shift();
      if (!next) {
        if (downloadsDone || cancelled) break;
        await new Promise((resolve) => {
          uploadWakeup = resolve;
          setTimeout(resolve, 120);
        });
        continue;
      }

      const { entry, fileObj } = next;
      report("uploading", entry.fileName);
      try {
        const serverPath = await uploadOneWithRetry(
          target,
          entry.targetDir,
          fileObj,
          createdCache,
          signal,
        );
        pathMap.set(entry.defaultPath, serverPath);
        uploaded += 1;
      } catch (err) {
        if (err?.name === "AbortError" || signal?.aborted) {
          cancelled = true;
          break;
        }
        failed.push({
          item: entry.item,
          fileName: entry.fileName,
          error: err.message || "Upload failed",
          is413: Boolean(err?.is413),
        });
      } finally {
        finishedCount += 1;
        report("uploading", entry.fileName);
      }
    }
  };

  const producers = Promise.all(
    Array.from({ length: Math.min(R2_CONCURRENCY, queue.length) }, downloadWorker),
  ).finally(() => {
    downloadsDone = true;
    wakeUploaders();
  });

  const consumers = Promise.all(
    Array.from({ length: target.uploadConcurrency }, uploadWorker),
  );

  await Promise.all([producers, consumers]);

  return {
    pathMap,
    skipped,
    uploaded,
    failed,
    cancelled,
    storageMode: target.mode,
  };
}
