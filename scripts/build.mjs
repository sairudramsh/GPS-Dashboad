import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const PUBLIC_DIR = join(ROOT, 'public');
const API_DIR = join(ROOT, 'api');

const REQUIRED_PUBLIC = [
  'index.html',
  'css/app.css',
  'js/app.js',
  'js/config.js',
  'js/api.js',
  'js/state.js',
  'js/rover3d.js',
  'js/charts.js',
  'js/map.js',
  'js/coverage.js',
  'js/locations.js',
  'js/routes.js',
  'js/control.js',
  'js/diagnostics.js'
];

const REQUIRED_API = [
  'health.js',
  'auth/login.js',
  'auth/logout.js',
  'auth/session.js',
  'auth/setup.js',
  'device/telemetry.js',
  'device/commands/next.js',
  'device/commands/ack.js',
  'dashboard/state.js',
  'dashboard/history.js',
  'dashboard/commands.js',
  'dashboard/device.js'
];

function walkJs(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkJs(full, out);
    else if (extname(entry) === '.js' || extname(entry) === '.mjs') out.push(full);
  }
  return out;
}

let errors = 0;

for (const rel of REQUIRED_PUBLIC) {
  const full = join(PUBLIC_DIR, rel);
  try {
    statSync(full);
  } catch {
    console.error(`Missing required public file: public/${rel}`);
    errors++;
  }
}

for (const rel of REQUIRED_API) {
  const full = join(API_DIR, rel);
  try {
    statSync(full);
  } catch {
    console.error(`Missing required API file: api/${rel}`);
    errors++;
  }
}

const FORBIDDEN_PUBLIC_PATTERNS = [
  /SUPABASE_SERVICE_ROLE_KEY/,
  /DEVICE_TOKEN/,
  /ADMIN_SETUP_KEY/,
  /setInsecure\(/
];

for (const file of walkJs(PUBLIC_DIR)) {
  const src = readFileSync(file, 'utf8');
  for (const pat of FORBIDDEN_PUBLIC_PATTERNS) {
    if (pat.test(src)) {
      console.error(`Forbidden pattern ${pat} found in public file: ${file}`);
      errors++;
    }
  }
}

const jsFiles = [...walkJs(PUBLIC_DIR), ...walkJs(API_DIR)];
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    console.error(`Syntax error in ${file}:\n${err.stderr?.toString() || err.message}`);
    errors++;
  }
}

if (errors > 0) {
  console.error(`Build check failed with ${errors} error(s).`);
  process.exit(1);
}

try {
  execFileSync(process.execPath, ['--test', 'tests/api_validation.test.mjs'], { stdio: 'inherit' });
} catch {
  console.error('Unit tests failed.');
  process.exit(1);
}

console.log(`IGRIS build verification passed (${jsFiles.length} JS files checked, tests passed, zero errors).`);
