import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = resolve(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(dirname(HERE), '..');            // frontend
const WORKSPACE_ROOT = resolve(PROJECT_ROOT, '..');
const BACKEND_ROOT = resolve(WORKSPACE_ROOT, 'PRODUCTION_loan-management-backend');

// Every extension the original script scanned, with its dangerous patterns.
const JS_PATTERNS = ['eval(', 'new Function(', 'document.write', 'dangerouslySetInnerHTML', 'child_process.exec('];
const C_PATTERNS = ['strcpy(', 'sprintf(', 'gets('];
const PHP_PATTERNS = ['shell_exec(', 'passthru(', 'system(', 'unserialize(', 'base64_decode(', 'assert('];

const BANNED_BY_EXT = {
  '.js': JS_PATTERNS, '.jsx': JS_PATTERNS, '.mjs': JS_PATTERNS, '.cjs': JS_PATTERNS,
  '.ts': JS_PATTERNS, '.tsx': JS_PATTERNS, '.vue': JS_PATTERNS, '.svelte': JS_PATTERNS,
  '.php': PHP_PATTERNS, '.phtml': PHP_PATTERNS,
  '.py': ['os.system(', 'subprocess.call(', 'pickle.loads(', 'yaml.load('],
  '.rb': ['Kernel.exec', 'Marshal.load('],
  '.java': ['Runtime.getRuntime(', 'new ProcessBuilder('],
  '.go': ['exec.Command('],
  '.rs': [],
  '.c': C_PATTERNS, '.h': C_PATTERNS, '.cpp': C_PATTERNS, '.hpp': C_PATTERNS,
  '.cs': ['Process.Start('],
  '.swift': [], '.kt': [], '.kts': [], '.scala': [],
  '.sh': [], '.bash': [], '.pl': [], '.lua': [],
  '.sql': ['xp_cmdshell('],
};

// Preserved from the original file.
const IGNORE_DIRS = new Set([
  'node_modules', 'vendor', 'dist', 'build', 'out', 'coverage',
  '.git', '.github', '.vscode', '.idea', 'storage', 'bootstrap',
  'tmp', 'temp', 'cache', '__pycache__', '.venv', 'venv',
  'target', 'bin', 'obj', 'Scripts', 'logs',
]);

// Optional auto-detection: set a project's checks to 'auto' and these run.
const LANGUAGE_PROFILES = {
  node: [
    { label: 'ESLint', cmd: 'npm', args: ['run', 'lint'] },
    { label: 'Vitest', cmd: 'npm', args: ['run', 'test'], parser: 'vitest' },
    { label: 'Build', cmd: 'npm', args: ['run', 'build'] },
  ],
  php: [
    { label: 'PHP syntax', kind: 'phpLint' },
    { label: 'Composer validate', cmd: 'composer', args: ['validate', '--no-check-publish'] },
    { label: 'PHPUnit', cmd: 'php', args: ['artisan', 'test'], parser: 'phpunit' },
  ],
  python: [
    { label: 'Python syntax', kind: 'pythonSyntax' },
    { label: 'Pytest', cmd: 'pytest', args: ['-q'], parser: 'vitest' },
  ],
  go: [
    { label: 'Go test', cmd: 'go', args: ['test', './...'] },
    { label: 'Go vet', cmd: 'go', args: ['vet', './...'] },
  ],
  rust: [{ label: 'Cargo check', cmd: 'cargo', args: ['check', '--all-targets'] }],
  java: [{ label: 'Maven test', cmd: 'mvn', args: ['-q', 'test'] }],
  ruby: [{ label: 'RSpec', cmd: 'bundle', args: ['exec', 'rspec'] }],
  dotnet: [{ label: '.NET build', cmd: 'dotnet', args: ['build', '--nologo'] }],
};

const PROJECTS = [
  {
    name: 'frontend',
    root: PROJECT_ROOT,
    checks: [
      { label: 'ESLint', cmd: 'npm', args: ['run', 'lint'] },              // original 1/4
      { label: 'Vitest', cmd: 'npm', args: ['run', 'test'], parser: 'vitest' }, // original 2/4
      { label: 'Vite build', cmd: 'npm', args: ['run', 'build'] },         // original 3/4
      { label: 'JSON integrity', kind: 'jsonSyntax' },                     // new: every byte of JSON
    ],
    env: {
      file: '.env.production',
      required: ['VITE_API_URL'],
      https: ['VITE_API_URL'],
    },
  },
  {
    name: 'backend',
    root: BACKEND_ROOT,
    checks: [
      { label: 'PHP syntax', kind: 'phpLint' },                            // every .php / .phtml
      { label: 'Composer validate', cmd: 'composer', args: ['validate', '--no-check-publish'] },
      {
        label: 'Class autoload',                                            // catches missing imports
        kind: 'phpClasses',
        classes: [
          'App\\Models\\User',
          'App\\Notifications\\VerifyEmailFrontend',
          'App\\Http\\Controllers\\AuthController',
          'App\\Providers\\AppServiceProvider',
        ],
      },
      { label: 'Laravel boot', cmd: 'php', args: ['artisan', 'route:list', '--json'], parser: 'jsonCount' },
      { label: 'PHPUnit', cmd: 'php', args: ['artisan', 'test'], parser: 'phpunit' },
    ],
    env: {
      file: '.env',
      required: [
        'APP_KEY', 'FRONTEND_URL', 'MAIL_MAILER', 'MAIL_HOST',
        'MAIL_USERNAME', 'MAIL_PASSWORD', 'MAIL_FROM_ADDRESS',
        'SESSION_SAME_SITE', 'CORS_ALLOWED_ORIGINS',
      ],
      https: ['FRONTEND_URL'],
      equals: { MAIL_MAILER: 'smtp', SESSION_SAME_SITE: 'none' },
    },
  },
];

// ============================================================================
// END CONFIG — ENGINE BELOW IS GENERIC, DO NOT EDIT PER PROJECT
// ============================================================================

const results = [];
const verbose = process.env.VERBOSE === '1';
const GREEN = '\x1b[32m', RED = '\x1b[31m', RESET = '\x1b[0m';

const PARSERS = {
  vitest: (out) => {
    const m = out.match(/Tests\s+(\d+)\s+passed/);
    return m ? `${m[1]} tests passed` : 'tests passed';
  },
  phpunit: (out) => {
    const m = out.match(/OK \((\d+) test/);
    return m ? `${m[1]} tests passed` : 'tests passed';
  },
  jsonCount: (out) => {
    const i = out.indexOf('[');
    if (i < 0) return 'no JSON found';
    try { return `${JSON.parse(out.slice(i)).length} items`; } catch { return 'invalid JSON output'; }
  },
};

function record(label, ok, ms, detail, output = '') {
  results.push({ label, ok, ms, detail, output });
}

function runCommand(project, check) {
  const started = Date.now();
  const res = spawnSync(check.cmd, check.args ?? [], {
    encoding: 'utf8',
    shell: true,
    cwd: project.root,
    maxBuffer: 10 * 1024 * 1024,
  });
  const ms = Date.now() - started;
  const output = `${res.stdout || ''}${res.stderr || ''}`;
  const parser = typeof check.parser === 'function'
    ? check.parser
    : (check.parser ? PARSERS[check.parser] : null);
  record(
    `${project.name}: ${check.label}`,
    res.status === 0,
    ms,
    res.status === 0 ? (parser?.(output) || 'clean') : 'failed',
    output
  );
}

// Every file of the requested types, no byte-size limit, with read errors tracked.
function walkFiles(root, exts, extraIgnore = []) {
  const out = [];
  (function scan(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      out.push({ path: dir, error: e.message });
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!IGNORE_DIRS.has(entry.name) && !extraIgnore.includes(entry.name)) scan(full);
      } else if (entry.isFile() && exts.includes(extname(entry.name).toLowerCase())) {
        out.push({ path: full });
      }
    }
  })(root);
  return out;
}

function readFile(entry) {
  return readFileSync(entry.path, 'utf8');
}

function phpLint(project) {
  const files = walkFiles(project.root, ['.php', '.phtml'], ['vendor', 'storage', 'bootstrap', 'cache']);
  const failed = [];
  for (const file of files) {
    if (file.error) { failed.push(`${relative(project.root, file.path)}: ${file.error}`); continue; }
    const res = spawnSync('php', ['-l', file.path], { encoding: 'utf8', cwd: project.root });
    if (res.status !== 0) failed.push(`${relative(project.root, file.path)}: ${(res.stdout + res.stderr).trim()}`);
  }
  record(
    `${project.name}: PHP syntax`,
    failed.length === 0,
    0,
    failed.length ? failed.join('; ') : `${files.length} PHP files clean`,
    failed.join('\n')
  );
}

function jsonSyntax(project) {
  const files = walkFiles(project.root, ['.json']);
  const failed = [];
  for (const file of files) {
    try {
      JSON.parse(readFile(file));                       // reads every byte
    } catch (e) {
      failed.push(`${relative(project.root, file.path)}: ${e.message}`);
    }
  }
  record(
    `${project.name}: JSON integrity`,
    failed.length === 0,
    0,
    failed.length ? failed.join('; ') : `${files.length} JSON files parsed`,
    failed.join('\n')
  );
}

function pythonSyntax(project) {
  const files = walkFiles(project.root, ['.py']);
  const failed = [];
  for (const file of files) {
    if (file.error) { failed.push(`${relative(project.root, file.path)}: ${file.error}`); continue; }
    const code = `import ast,sys; ast.parse(open(sys.argv[1],encoding='utf-8').read())`;
    const res = spawnSync('python', ['-c', code, file.path], { encoding: 'utf8', cwd: project.root });
    if (res.status !== 0) failed.push(`${relative(project.root, file.path)}: ${res.stderr.trim()}`);
  }
  record(
    `${project.name}: Python syntax`,
    failed.length === 0,
    0,
    failed.length ? failed.join('; ') : `${files.length} Python files parsed`,
    failed.join('\n')
  );
}

function phpClasses(project, check) {
  const code = `require 'vendor/autoload.php'; foreach (['${check.classes.join("','")}'] as $c) { if (!class_exists($c)) { fwrite(STDERR, 'missing class: '.$c); exit(1); } } echo 'autoload ok';`;
  runCommand(project, {
    label: check.label,
    cmd: `php -r "${code}"`,
    args: [],
    parser: (out) => out.includes('autoload ok') ? 'critical classes resolved' : 'class load failed',
  });
}

function readEnv(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let value = line.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in out)) out[key] = value;  // first occurrence wins, like Laravel Dotenv
  }
  return out;
}

function envCheck(project) {
  const cfg = project.env;
  const env = readEnv(join(project.root, cfg.file));
  const problems = [];
  for (const key of cfg.required ?? []) if (!env[key]) problems.push(`missing ${key}`);
  for (const key of cfg.https ?? []) {
    if (env[key] && !env[key].startsWith('https://')) problems.push(`${key} must be https://`);
  }
  for (const [key, expected] of Object.entries(cfg.equals ?? {})) {
    if (env[key] && env[key] !== expected) problems.push(`${key} must be ${expected}`);
  }
  record(
    `${project.name}: Env sanity`,
    problems.length === 0,
    0,
    problems.length ? problems.join('; ') : `${cfg.file}: ${cfg.required?.length ?? 0} required keys present`,
    problems.join('\n')
  );
}

function detectStacks(root) {
  const stacks = [];
  if (existsSync(join(root, 'package.json'))) stacks.push('node');
  if (existsSync(join(root, 'composer.json'))) stacks.push('php');
  if (['pyproject.toml', 'requirements.txt', 'setup.py'].some((f) => existsSync(join(root, f)))) stacks.push('python');
  if (existsSync(join(root, 'go.mod'))) stacks.push('go');
  if (existsSync(join(root, 'Cargo.toml'))) stacks.push('rust');
  if (existsSync(join(root, 'pom.xml')) || existsSync(join(root, 'build.gradle'))) stacks.push('java');
  if (existsSync(join(root, 'Gemfile'))) stacks.push('ruby');
  return stacks;
}

// Original stage 4/4, upgraded: every supported text file, every byte, no size cap.
function securityScan() {
  const files = PROJECTS.filter((p) => existsSync(p.root))
    .flatMap((p) => walkFiles(p.root, Object.keys(BANNED_BY_EXT)));
  const hits = [];
  for (const file of files) {
    if (file.error) { hits.push(`${file.path} -> unreadable: ${file.error}`); continue; }
    const text = readFile(file);
    for (const pattern of BANNED_BY_EXT[extname(file.path).toLowerCase()] ?? []) {
      if (text.includes(pattern)) hits.push(`${file.path} -> ${pattern}`);
    }
  }
  record(
    'Global: Security scan',
    hits.length === 0,
    0,
    hits.length ? hits.join('; ') : `${files.length} files scanned across ${PROJECTS.length} projects, 0 dangerous patterns`,
    hits.join('\n')
  );
}

// ---- Run all checks --------------------------------------------------------
for (const project of PROJECTS) {
  if (!existsSync(project.root)) {
    record(`${project.name}: Project root`, false, 0, `missing root: ${project.root}`);
    continue;
  }
  const checks = project.checks === 'auto'
    ? detectStacks(project.root).flatMap((s) => LANGUAGE_PROFILES[s] ?? [])
    : (project.checks ?? []);

  for (const check of checks) {
    if (check.kind === 'phpLint') phpLint(project);
    else if (check.kind === 'phpClasses') phpClasses(project, check);
    else if (check.kind === 'jsonSyntax') jsonSyntax(project);
    else if (check.kind === 'pythonSyntax') pythonSyntax(project);
    else runCommand(project, check);
  }
  if (project.env) envCheck(project);
}
securityScan();

// ---- Report (original format preserved) ------------------------------------
console.log('\n——————— FULL GLOBAL CHECK REPORT ———————\n');
results.forEach((r, i) => {
  const status = r.ok ? `${GREEN}PASS${RESET}` : `${RED}FAIL${RESET}`;
  console.log(`[${i + 1}/${results.length}] ${r.label.padEnd(42)} ${status}  (${r.ms}ms)`);
  console.log(`         ${r.detail}`);
  if ((!r.ok || verbose) && r.output) {
    console.log(r.output.split('\n').map((l) => `         ${l}`).join('\n'));
  }
});
const passed = results.filter((r) => r.ok).length;
const allPassed = passed === results.length;
const color = allPassed ? GREEN : RED;
console.log(`\nTOTAL: ${color}${passed}/${results.length} checks passed${RESET}`);
console.log(allPassed ? `${GREEN}ALL GREEN${RESET}\n` : `${RED}FAILED — see items above${RESET}\n`);
process.exit(allPassed ? 0 : 1);