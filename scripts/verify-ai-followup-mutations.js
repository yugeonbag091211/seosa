'use strict';
// Focused mutation audit. Every mutation is applied in memory in a fresh child process;
// no source file, real shopping service, database or LLM is changed or called.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');
const mutations = {
  'relative-floor': ['_ai-conditions.js',
    'if (o.over > 1 && asksDearer(o.question)) min = Math.max(min, o.over + 1);',
    'if (o.over > 1 && !min && asksDearer(o.question)) min = max && max <= o.over ? 0 : o.over + 1;'],
  'empty-alternative': ['_ai-lite.js',
    'if (leastShown && p.search && !searchFailed && !pool.length && (!outside || beats(leastShown, outside.price)))',
    'if (false && leastShown && p.search && !searchFailed && !pool.length && (!outside || beats(leastShown, outside.price)))'],
  'duplicate-name': ['_ai-lite.js', 'const sameNamed = new Set(again ?', 'const sameNamed = new Set(false ?'],
  'generic-outage': ['_ai-lite.js',
    "const mute = !p.search && !lines.length && GENERAL.test(question) ? (trace.llm === 'ok' ? 'unsure' : 'late') : p.search",
    'const mute = p.search'],
  'failed-search-is-not-empty': ['_ai-lite.js',
    'if (leastShown && p.search && !searchFailed && !pool.length && (!outside || beats(leastShown, outside.price)))',
    'if (leastShown && p.search && !pool.length && (!outside || beats(leastShown, outside.price)))']
};
const selected = process.argv[2];
if (selected) {
  if (selected !== 'control') {
    const [file, from, to] = mutations[selected] || [];
    if (!file) throw new Error('unknown mutation: ' + selected);
    const target = path.resolve(__dirname, '..', 'api', file);
    const load = Module._extensions['.js'];
    Module._extensions['.js'] = (mod, filename) => {
      if (filename !== target) return load(mod, filename);
      const source = fs.readFileSync(filename, 'utf8');
      if (source.indexOf(from) < 0 || source.indexOf(from) !== source.lastIndexOf(from)) throw new Error('mutation anchor missing or ambiguous: ' + selected);
      mod._compile(source.replace(from, to), filename);
    };
  }
  const filename = path.resolve(__dirname, 'test-ai-check.js');
  const source = fs.readFileSync(filename, 'utf8');
  const opening = source.indexOf('(async () => {');
  const section = source.indexOf("  section('후속 가격 비교 — 새 후보가 없거나 모델이 늦어도 실제 확인한 값으로 답한다');");
  const ending = source.lastIndexOf('  console.log(');
  if (opening < 0 || section < opening || ending < section) throw new Error('focused test markers missing');
  const test = new Module(filename, module);
  test.filename = filename;
  test.paths = Module._nodeModulePaths(path.dirname(filename));
  test._compile(source.slice(0, opening) + '(async () => {\n' + source.slice(section, ending) + source.slice(ending), filename);
} else {
  let failed = 0;
  for (const id of ['control', ...Object.keys(mutations)]) {
    const r = spawnSync(process.execPath, [__filename, id], { encoding: 'utf8', timeout: 30000, env: process.env });
    const out = r.stdout || '', assertionFailure = /\bFAIL\b/.test(out) && /\b[1-9]\d* FAIL\b/.test(out);
    const passed = id === 'control' ? r.status === 0 && /\b0 FAIL\b/.test(out) : r.status === 1 && assertionFailure;
    console.log((passed ? 'PASS' : 'FAIL') + ' ' + id + (passed && id !== 'control' ? ' — mutation detected' : ''));
    if (!passed) { failed++; console.log(out.slice(-5000)); console.error(r.stderr || r.error || ''); }
  }
  console.log('Mutation audit: ' + (Object.keys(mutations).length + 1 - failed) + ' PASS / ' + failed + ' FAIL');
  process.exitCode = failed ? 1 : 0;
}