'use strict';
// PL1..PL6: the same code installed as a Claude Code plugin, where no installer has run: no hooks in settings.json, no rule in
// CLAUDE.md and no config.json. And both ways at once: every session would be measured and asked twice.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const read = (...p) => JSON.parse(fs.readFileSync(path.join(ROOT, ...p), 'utf8'));

function mk(settings) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-plugin-'));
  test.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.claude'));
  if (settings) fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify(settings));
  return home;
}
function run(home, plugin, extra = {}) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, AUTOSPLIT_HOME: path.join(home, 'data'), AUTOSPLIT_NO_CONDUCTOR: '1', ...extra };
  for (const k of ['AUTOSPLIT_CHAIN', 'AUTOSPLIT_WRAP', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_ROOT']) if (!(k in extra)) delete env[k];
  if (plugin) env.CLAUDE_PLUGIN_ROOT = plugin === true ? ROOT : plugin;
  const input = JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'S1', transcript_path: path.join(home, 't.jsonl'), cwd: home });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'hook.js')], { input, env, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}
const config = (home) => { try { return JSON.parse(fs.readFileSync(path.join(home, 'data', 'config.json'), 'utf8')); } catch { return null; } };
const wired = (cmd) => ({ hooks: { PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: cmd }] }] } });

test('PL1 the plugin files agree with the package and with the hooks install.js wires', () => {
  const p = read('.claude-plugin', 'plugin.json');
  assert.strictEqual(p.version, read('package.json').version);
  assert.deepStrictEqual(read('.claude-plugin', 'marketplace.json').plugins.map((x) => [x.name, x.source]), [[p.name, './']]);
  const h = read('hooks', 'hooks.json').hooks;
  const added = [...fs.readFileSync(path.join(ROOT, 'install.js'), 'utf8').matchAll(/^ {4}add\('(\w+)', (null|'\*'), (\d+)\)/gm)].map((m) => [m[1], m[2] === 'null' ? undefined : '*', Number(m[3])]);
  assert.strictEqual(added.length, 5);
  assert.deepStrictEqual(Object.entries(h).map(([ev, [g]]) => [ev, g.matcher, g.hooks[0].timeout]), added);
  for (const [g] of Object.values(h)) assert.deepStrictEqual([g.hooks[0].command, g.hooks[0].args], ['node', ['${CLAUDE_PLUGIN_ROOT}/hook.js']]);
});

test('PL2 as a plugin, the session gets the rule from the hook; installed by install.js it is in CLAUDE.md already', () => {
  const asPlugin = run(mk(), true);
  assert.match(asPlugin, /Sessions split themselves: AUTOSPLIT/);
  assert.match(asPlugin, /Your chain is the only one/);
  assert.ok(!/\{\{\w+\}\}/.test(asPlugin), 'no unfilled {{NAME}}');
  assert.ok(asPlugin.length < 10000, `${asPlugin.length} characters: Claude Code cuts hook context at 10,000`);
  assert.ok(!/Sessions split themselves/.test(run(mk(), false)));
  assert.ok(!/Sessions split themselves/.test(run(mk(), path.join(os.tmpdir(), 'another-plugin'))), 'the variable of another plugin does not count');
});

test('PL3 install.js was run as well: the plugin copy stands back, the installed one works', () => {
  const both = wired('node "/home/x/.claude/skills/autosplit/hook.js"');
  assert.strictEqual(run(mk(both), true), '');
  assert.match(run(mk(both), false), /Your chain is the only one/);
  assert.match(run(mk(wired('node "/home/x/other/hook.js"')), true), /Sessions split themselves/, 'someone else\'s hook.js is not ours');
});

test('PL4 the first plugin session gets the limits of a 200K window, as a first install does; an existing config is kept', () => {
  const home = mk();
  assert.match(run(home, true), /soft 100K/);
  assert.strictEqual(config(home).softTokens, 100000);
  assert.strictEqual(config(home).hardTokens, 130000);
  const own = mk(); fs.mkdirSync(path.join(own, 'data')); fs.writeFileSync(path.join(own, 'data', 'config.json'), '{"softTokens":222000}');
  run(own, true);
  assert.deepStrictEqual(config(own), { softTokens: 222000, notesAsked: 1 });
});

test('PL5 settings.json is read from CLAUDE_CONFIG_DIR when that is set', () => {
  const home = mk(); const dir = path.join(home, 'elsewhere'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(wired('node "/x/claude-code-autosplit/hook.js"')));
  assert.strictEqual(run(home, true, { CLAUDE_CONFIG_DIR: dir }), '');
});

test('PL6 a config folder reached through a link (dotfiles) is still the plugin', () => {
  const home = mk(); const link = path.join(home, 'link');
  fs.symlinkSync(ROOT, link, 'junction');
  try { assert.match(run(home, link), /Sessions split themselves/); } finally { fs.unlinkSync(link); }
});
