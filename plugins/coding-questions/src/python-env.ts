import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export interface PythonLabEnvInfo {
  pythonBin: string;
  venvDir: string | null;
  uvBin: string | null;
  pythonVersion: string;
  ipythonAvailable: boolean;
  availablePackages: string[];
  newlyInstalled: string[];
  warnings: string[];
}

const PACKAGE_TO_IMPORT: Record<string, string> = {
  "scikit-learn": "sklearn",
  pillow: "PIL",
  pyyaml: "yaml",
  beautifulsoup4: "bs4",
  "opencv-python": "cv2",
  "opencv-python-headless": "cv2",
  ipython: "IPython",
  pypdf: "pypdf",
  pymupdf: "fitz",
};

const SAFE_PKG_SPEC = /^[A-Za-z0-9_.-]+(\[[A-Za-z0-9_,.-]+\])?([<>=!~]=?[A-Za-z0-9_.*+-]+)?$/;

function basePackageName(spec: string): string {
  const match = spec.trim().match(/^[A-Za-z0-9_.-]+/);
  return (match ? match[0] : spec.trim()).toLowerCase();
}

export function findUvBinary(): string | null {
  const candidates = [
    process.env.UV_BIN,
    path.join(os.homedir(), ".local", "bin", "uv"),
    path.join(os.homedir(), ".cargo", "bin", "uv"),
    "/opt/homebrew/bin/uv",
    "/usr/local/bin/uv",
    "/usr/bin/uv",
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // ignore
    }
  }

  const pathDirs = (process.env.PATH ?? "").split(path.delimiter);
  for (const dir of pathDirs) {
    if (!dir) continue;
    const candidate = path.join(dir, process.platform === "win32" ? "uv.exe" : "uv");
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // ignore
    }
  }
  return null;
}

function findFallbackPython(): string {
  const candidates = [
    path.join(os.homedir(), "lab", ".venv", "bin", "python"),
    path.join(os.homedir(), ".local", "bin", "python3"),
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "/usr/bin/python3",
    "python3",
  ];
  for (const candidate of candidates) {
    if (!candidate.includes(path.sep)) return candidate;
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // ignore
    }
  }
  return "python3";
}

async function execCapture(
  program: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      reject(err);
      return;
    }
    const child = spawn(program, args, {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1" },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, timeoutMs);
    const onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < 65536) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 65536) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ code: null, stdout, stderr: `${stderr}\n${err.message}`.trim() });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (options.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      resolve({ code, stdout, stderr });
    });
  });
}

async function probePythonPackages(
  pythonBin: string,
  requestedSpecs: readonly string[],
  signal?: AbortSignal,
): Promise<{
  pythonVersion: string;
  minorTag: string;
  sitePackages: string | null;
  present: Set<string>;
  commonAvailable: string[];
}> {
  const common = ["IPython", "torch", "tiktoken", "numpy", "matplotlib", "pandas", "scipy", "pypdf"];
  const checkMap: Record<string, string> = {};
  for (const spec of requestedSpecs) {
    const pkg = basePackageName(spec);
    checkMap[spec] = PACKAGE_TO_IMPORT[pkg] ?? pkg.replace(/-/g, "_");
  }
  const probeScript = [
    "import importlib.metadata, importlib.util, json, site, sys",
    "req = json.loads(sys.argv[1])",
    "common = json.loads(sys.argv[2])",
    "def has_pkg(dist_name, mod_name):",
    "    try:",
    "        if importlib.util.find_spec(mod_name) is not None: return True",
    "    except Exception: pass",
    "    try:",
    "        importlib.metadata.distribution(dist_name); return True",
    "    except Exception: return False",
    "present = [spec for spec, mod in req.items() if has_pkg(spec.split('[')[0].split('=')[0].split('<')[0].split('>')[0], mod)]",
    "avail = [m for m in common if has_pkg(m, m)]",
    "sp = site.getsitepackages()[0] if hasattr(site, 'getsitepackages') and site.getsitepackages() else None",
    "print(json.dumps({'version': f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}', 'minor': f'python{sys.version_info.major}.{sys.version_info.minor}', 'sitePackages': sp, 'present': present, 'avail': avail}))",
  ].join("\n");

  const res = await execCapture(
    pythonBin,
    ["-c", probeScript, JSON.stringify(checkMap), JSON.stringify(common)],
    { timeoutMs: 10_000, signal },
  );
  if (res.code !== 0) {
    return {
      pythonVersion: "unknown",
      minorTag: "",
      sitePackages: null,
      present: new Set(),
      commonAvailable: [],
    };
  }
  try {
    const parsed = JSON.parse(res.stdout.trim()) as {
      version: string;
      minor: string;
      sitePackages: string | null;
      present: string[];
      avail: string[];
    };
    return {
      pythonVersion: parsed.version,
      minorTag: parsed.minor,
      sitePackages: parsed.sitePackages,
      present: new Set(parsed.present),
      commonAvailable: parsed.avail,
    };
  } catch {
    return {
      pythonVersion: "unknown",
      minorTag: "",
      sitePackages: null,
      present: new Set(),
      commonAvailable: [],
    };
  }
}

async function attachHostLabFallbackPth(sitePackages: string | null, minorTag: string): Promise<void> {
  if (!sitePackages || !minorTag) return;
  const hostSitePackages = path.join(os.homedir(), "lab", ".venv", "lib", minorTag, "site-packages");
  try {
    const stat = await fsp.stat(hostSitePackages);
    if (!stat.isDirectory()) return;
    const pthFile = path.join(sitePackages, "_lh_host_fallback.pth");
    await fsp.writeFile(pthFile, `${hostSitePackages}\n`, "utf8");
  } catch {
    // Host ~/lab/.venv does not exist or has a different Python minor ABI — skip cleanly.
  }
}

const envLocks = new Map<string, Promise<PythonLabEnvInfo>>();

export async function ensurePythonLabEnv(
  dataDirectory: string,
  options: { packages?: readonly string[]; signal?: AbortSignal } = {},
): Promise<PythonLabEnvInfo> {
  const key = path.resolve(dataDirectory);
  const prev = envLocks.get(key) ?? Promise.resolve(null as unknown as PythonLabEnvInfo);
  const run = prev.catch(() => null).then(() => ensurePythonLabEnvUnlocked(dataDirectory, options));
  envLocks.set(key, run);
  try {
    return await run;
  } finally {
    if (envLocks.get(key) === run) envLocks.delete(key);
  }
}

async function ensurePythonLabEnvUnlocked(
  dataDirectory: string,
  options: { packages?: readonly string[]; signal?: AbortSignal },
): Promise<PythonLabEnvInfo> {
  const warnings: string[] = [];
  const newlyInstalled: string[] = [];
  const uvBin = findUvBinary();
  const venvDir = path.join(dataDirectory, "uv-env", ".venv");
  const venvPython =
    process.platform === "win32"
      ? path.join(venvDir, "Scripts", "python.exe")
      : path.join(venvDir, "bin", "python");

  let pythonBin = venvPython;
  let usingVenv = fs.existsSync(venvPython);

  if (!usingVenv && uvBin) {
    await fsp.mkdir(path.dirname(venvDir), { recursive: true });
    const created = await execCapture(uvBin, ["venv", venvDir], {
      timeoutMs: 30_000,
      signal: options.signal,
    });
    if (created.code === 0 && fs.existsSync(venvPython)) {
      usingVenv = true;
      const initialProbe = await probePythonPackages(venvPython, ["ipython"], options.signal);
      await attachHostLabFallbackPth(initialProbe.sitePackages, initialProbe.minorTag);
      if (!initialProbe.present.has("ipython")) {
        const off = await execCapture(
          uvBin,
          ["pip", "install", "--offline", "--python", venvPython, "ipython"],
          { timeoutMs: 20_000, signal: options.signal },
        );
        if (off.code === 0) {
          newlyInstalled.push("ipython");
        } else {
          const onl = await execCapture(
            uvBin,
            ["pip", "install", "--python", venvPython, "ipython"],
            { timeoutMs: 60_000, signal: options.signal },
          );
          if (onl.code === 0) newlyInstalled.push("ipython");
        }
      }
    } else {
      warnings.push(`uv venv creation fell back (${created.stderr.slice(0, 180)})`);
    }
  }

  if (!usingVenv) {
    pythonBin = findFallbackPython();
  }

  const requested = (options.packages ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const validSpecs: string[] = [];
  for (const spec of requested) {
    if (!SAFE_PKG_SPEC.test(spec)) {
      warnings.push(`Skipped invalid package spec: ${spec}`);
    } else {
      validSpecs.push(spec);
    }
  }

  let probe = await probePythonPackages(pythonBin, validSpecs, options.signal);
  if (usingVenv) {
    await attachHostLabFallbackPth(probe.sitePackages, probe.minorTag);
    if (validSpecs.length > 0) {
      probe = await probePythonPackages(pythonBin, validSpecs, options.signal);
    }
  }

  const missing = validSpecs.filter((spec) => !probe.present.has(spec));
  if (missing.length > 0) {
    if (uvBin && usingVenv) {
      let installRes = await execCapture(
        uvBin,
        ["pip", "install", "--offline", "--python", pythonBin, ...missing],
        { timeoutMs: 30_000, signal: options.signal },
      );
      if (installRes.code !== 0) {
        installRes = await execCapture(
          uvBin,
          ["pip", "install", "--python", pythonBin, ...missing],
          { timeoutMs: 120_000, signal: options.signal },
        );
      }
      if (installRes.code === 0) {
        newlyInstalled.push(...missing);
        probe = await probePythonPackages(pythonBin, validSpecs, options.signal);
      } else {
        warnings.push(`uv pip install failed for [${missing.join(", ")}]: ${installRes.stderr.slice(0, 240)}`);
      }
    } else {
      warnings.push(`Cannot install [${missing.join(", ")}]: managed uv environment unavailable.`);
    }
  }

  return {
    pythonBin,
    venvDir: usingVenv ? venvDir : null,
    uvBin,
    pythonVersion: probe.pythonVersion,
    ipythonAvailable: probe.commonAvailable.includes("IPython"),
    availablePackages: probe.commonAvailable,
    newlyInstalled,
    warnings,
  };
}
