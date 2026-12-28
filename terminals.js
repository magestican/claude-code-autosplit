// autosplit terminals: open a command in a new terminal window/tab, and detect which terminal a
// session runs in. The conductor uses it to start `autosplit run --chain <id>` (README "Terminals").
// Every opener returns at once; the opened command reports back by writing the chain file.
'use strict';
const { spawn, spawnSync } = require('child_process');

const KINDS = ['console', 'wt', 'terminal-app', 'iterm', 'tmux', 'gnome-terminal', 'konsole', 'kitty', 'wezterm', 'alacritty', 'xterm'];

// The terminal the current process runs in, from the variables terminals set. null = unknown.
function detect(env = process.env) {
  if (env.TMUX) return 'tmux';
  if (env.WT_SESSION) return 'wt';
  if (env.KITTY_WINDOW_ID) return 'kitty';
  if (env.WEZTERM_PANE) return 'wezterm';
  if (env.KONSOLE_VERSION) return 'konsole';
  if (env.ALACRITTY_WINDOW_ID || env.ALACRITTY_SOCKET) return 'alacritty';
  if (env.TERM_PROGRAM === 'iTerm.app') return 'iterm';
  if (env.TERM_PROGRAM === 'Apple_Terminal') return 'terminal-app';
  if (env.GNOME_TERMINAL_SCREEN || env.GNOME_TERMINAL_SERVICE) return 'gnome-terminal';
  return null; // VS Code, JetBrains and unknown terminals cannot be asked for a new window
}

function has(cmd) {
  const r = process.platform === 'win32'
    ? spawnSync('where', [cmd], { stdio: 'ignore', windowsHide: true })
    : spawnSync('sh', ['-c', `command -v '${cmd}'`], { stdio: 'ignore' });
  return r.status === 0;
}
const BIN = { wt: 'wt.exe', 'terminal-app': 'osascript', iterm: 'osascript', tmux: 'tmux', 'gnome-terminal': 'gnome-terminal', konsole: 'konsole', kitty: 'kitty', wezterm: 'wezterm', alacritty: 'alacritty', xterm: 'xterm' };
function available(kind) {
  if (kind === 'console') return process.platform === 'win32';
  if ((kind === 'terminal-app' || kind === 'iterm') && process.platform !== 'darwin') return false;
  return !!BIN[kind] && has(BIN[kind]);
}
function osDefault() {
  if (process.platform === 'win32') return 'console';
  if (process.platform === 'darwin') return 'terminal-app';
  for (const k of ['gnome-terminal', 'konsole', 'kitty', 'wezterm', 'alacritty', 'xterm']) if (available(k)) return k;
  return null;
}

// config.terminal ('auto' | kind), else the terminal the chain's session was started in, else the OS default.
function choose(cfg, detected) {
  if (cfg.terminalCommand) return 'custom';
  const wanted = cfg.terminal && cfg.terminal !== 'auto' ? cfg.terminal : detected;
  if (wanted && KINDS.includes(wanted) && available(wanted)) return wanted;
  return osDefault();
}

const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`; // POSIX shell quoting
const wtq = (s) => String(s).replace(/;/g, '\\;'); // Windows Terminal reads a bare ; as the next command
const asq = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"'); // AppleScript string body

// argv: the command to run (absolute paths). Returns [file, args, spawnOptions].
function plan(kind, argv, o) {
  // The title comes from a handoff, which a model wrote. Only plain characters pass: `;` starts a new command in Windows
  // Terminal, tmux runs `#(...)`, and a custom command may be a shell line (test T2).
  const title = String(o.title || 'autosplit').replace(/[^\p{L}\p{N} .,:()_/+-]/gu, ' ').slice(0, 100);
  const shellLine = `cd ${sq(o.cwd)} && ${argv.map(sq).join(' ')}`;
  switch (kind) {
    case 'console': {
      const odd = argv.find((a) => /["\r\n]|%[^%]+%/.test(a)); // cmd.exe would end the quotes there, or put a variable's value in
      if (odd) throw new Error(`this path cannot be opened in a console window: ${odd}. Set "terminal" to "wt" in config.json`);
      const line = `/d /s /c "start "${title}" ${argv.map((a) => `"${a}"`).join(' ')}"`;
      return ['cmd.exe', [line], { windowsVerbatimArguments: true }];
    }
    case 'wt': return ['wt.exe', ['-w', '0', 'new-tab', '--title', title, '-d', wtq(o.cwd), ...argv.map(wtq)], {}];
    case 'terminal-app': return ['osascript', ['-e', `tell application "Terminal" to do script "${asq(shellLine)}"`, '-e', 'tell application "Terminal" to activate'], {}];
    case 'iterm': return ['osascript', ['-e', `tell application "iTerm" to create window with default profile command "${asq(`sh -c ${sq(shellLine)}`)}"`], {}];
    case 'tmux': return ['tmux', ['new-window', '-n', title.slice(0, 40), '-c', String(o.cwd).replace(/#/g, '##'), argv.map(sq).join(' ')], {}];
    case 'gnome-terminal': return ['gnome-terminal', ['--title', title, '--working-directory', o.cwd, '--', ...argv], {}];
    case 'konsole': return ['konsole', ['--workdir', o.cwd, '-p', `tabtitle=${title}`, '-e', ...argv], {}];
    case 'kitty': return ['kitty', ['--title', title, '--directory', o.cwd, ...argv], {}];
    case 'wezterm': return ['wezterm', ['start', '--cwd', o.cwd, '--', ...argv], {}];
    case 'alacritty': return ['alacritty', ['--title', title, '--working-directory', o.cwd, '-e', ...argv], {}];
    case 'xterm': return ['xterm', ['-T', title, '-e', ...argv], {}];
    case 'custom': {
      const fill = (s) => String(s).replace(/\{title\}/g, title).replace(/\{cwd\}/g, o.cwd).replace(/\{command\}/g, argv.map(sq).join(' '));
      const t = o.terminalCommand;
      // As an argument of its own {cwd} is safe; inside a longer text a shell may read it, and the folder name is not ours.
      if (t.some((p) => p !== '{cwd}' && String(p).includes('{cwd}')) && /[$`"';|&<>\r\n]/.test(o.cwd)) throw new Error(`the folder name has characters a shell would read: ${o.cwd}. Give {cwd} an entry of its own in terminalCommand`);
      const out = [];
      for (const part of t) { if (part === '{argv}') out.push(...argv); else out.push(fill(part)); }
      return [out[0], out.slice(1), {}];
    }
    default: throw new Error(`unknown terminal "${kind}"`);
  }
}

function open(kind, argv, o) {
  const [file, args, opts] = plan(kind, argv, o);
  const p = spawn(file, args, { cwd: o.cwd, env: o.env, detached: true, stdio: 'ignore', windowsHide: true, ...opts });
  p.on('error', () => {}); // a missing binary shows up as the wrapper never claiming the chain (start timeout)
  p.unref();
  return { file, args };
}

module.exports = { KINDS, detect, choose, plan, open, available };
