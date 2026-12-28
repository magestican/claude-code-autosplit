// The note-taker (config notes: true). Chat is lost when a session ends, compacts or hands over, so what the user asked for
// is written into a file of the project, in their own words, before the turn may end. hook.js calls this at two moments:
// a new prompt (a reminder) and the end of a turn (the check).
// Limits: it cannot tell a remark from an ask, so a remark is noted too; a plain yes and a plain question are told by English
// words and by "?". It sees that the notes file was written after the message, not whether the note is faithful.
'use strict';
const fs = require('fs');

const MAX_BLOCKS = 3;
const COMPLAINT = /\b(terrible|awful|ugly|bad|wrong|broken|laggy|slow|annoying|confusing|missing|doesn'?t work|not working|i asked for|should (be|have))\b/i;
const REQUEST = /\b(can you|could you|would you|will you|please|make sure|be sure|i want|i need|you should|let'?s|go ahead)\b/i;
const YES = new Set('yes yeah yep ok okay sure no nope thanks thank you great good nice perfect cool fine looks continue go on ahead do it that is so very much all right lgtm'.split(' '));
// Not typed by the user: notices, commands and Claude Code's own text start like this, and so do autosplit's prompts.
const NOT_TYPED = /^\s*(<|\/\w|\[SYSTEM NOTIFICATION|\[autosplit|Caveat:)/;

const textOf = (c) => (Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : String(c || ''));
const clean = (c) => textOf(c).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

// Everything the user typed counts, except a plain yes or thanks and a plain question. A list of asking words was tried first:
// on a real session it missed the corrections ("not the documentation"), which are the messages that hurt most when lost.
function isAsk(prompt) {
  const t = clean(prompt);
  if (!t || NOT_TYPED.test(t)) return false;
  if ((t.toLowerCase().match(/[\p{L}\p{N}']+/gu) || []).every((w) => YES.has(w))) return false;
  const onlyQuestions = t.split(/(?<=[.!?])\s+|\n+/).every((x) => x.trim().endsWith('?'));
  return !onlyQuestions || REQUEST.test(t) || COMPLAINT.test(t);
}

// What the user typed in this entry: a prompt (top), or a message sent while Claude was working. null = something else.
function typed(e) {
  if (!e || e.isSidechain) return null;
  const a = e.type === 'attachment' && e.attachment;
  if (a) return a.type === 'queued_command' && (!a.origin || a.origin.kind === 'human') ? { text: clean(a.prompt), top: false } : null;
  if (e.type !== 'user' || e.isMeta || e.isCompactSummary || !e.message) return null;
  const c = e.message.content;
  if (Array.isArray(c) && c.some((b) => b && b.type === 'tool_result')) return null;
  const text = clean(c);
  return text && !NOT_TYPED.test(text) ? { text, top: true } : null;
}

const baseName = (p) => String(p || '').split(/[\\/]/).pop();
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Does this tool call write the notes file? A shell command counts only when the file is what it writes to.
function writesNotes(b, file) {
  const name = baseName(file);
  const i = b.input || {};
  if (['Edit', 'Write', 'MultiEdit'].includes(b.name)) return baseName(i.file_path).toLowerCase() === name.toLowerCase();
  if (b.name !== 'Bash' && b.name !== 'PowerShell') return false;
  const target = `["']?(?:[^\\s"'|;&<>]*[\\\\/])?${escaped(name)}\\b`;
  return [
    `>>?\\s*${target}`,
    `\\b(?:tee|Add-Content|Set-Content|Out-File)\\b[^|;&\\n]*?\\s${target}`,
    `\\bsed\\s+-i[^|;&\\n]*\\s${target}`,
    `\\bopen\\(\\s*${target}["']\\s*,\\s*["'][wa]`,
    `\\b(?:write|append)File(?:Sync)?\\(\\s*${target}`,
  ].some((r) => new RegExp(r, 'i').test(String(i.command || '')));
}

// The asks of the current turn with no note after them: [{ text, key }]. The turn begins at the last prompt.
function unwritten(entries, file) {
  let start = entries.length - 1;
  while (start >= 0 && !(typed(entries[start]) || {}).top) start--;
  if (start < 0) return [];
  const failed = new Set();
  const writes = [];
  const asks = [];
  for (let i = start; i < entries.length; i++) {
    const e = entries[i];
    const said = typed(e);
    if (said && isAsk(said.text)) asks.push({ text: said.text, key: e.uuid || `${i}`, at: i });
    if (e.isSidechain || !e.message || !Array.isArray(e.message.content)) continue;
    for (const b of e.message.content) {
      if (b && b.type === 'tool_use' && writesNotes(b, file)) writes.push({ id: b.id, at: i });
      if (b && b.type === 'tool_result' && b.is_error) failed.add(b.tool_use_id);
    }
  }
  const last = Math.max(-1, ...writes.filter((w) => !failed.has(w.id)).map((w) => w.at));
  return asks.filter((a) => a.at > last).map(({ text, key }) => ({ text, key }));
}

function readTranscript(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
}

const HOW = 'in their own words, quoted and dated, one open item per point';
function reminder(file, owner) {
  return `[autosplit notes] If this message asks for, decides or corrects something, write it into ${file} before you start: ${HOW}. ` +
    `Mark an item done when it is. This is a setting ${owner} switched on ("notes" in autosplit's config).`;
}
function stopReason(asks, file, owner) {
  const quote = (t) => `"${t.length > 300 ? `${t.slice(0, 300)}...` : t}"`;
  return `[autosplit notes] ${owner} said this, and ${file} was not written after it: ${asks.map((a) => quote(a.text)).join(' and ')}. ` +
    `Write it there, ${HOW}, then end your turn. This is a setting ${owner} switched on ("notes" in autosplit's config).`;
}

// install.js: the answer to "do you want the note-taker?". A flag answers it, an earlier answer stands, and otherwise it is
// asked once. undefined = nobody can type here (an agent or a script runs the installer): nothing is decided, it stays off.
async function choose(argv, current, { input, output, tty }) {
  const i = argv.indexOf('--notes');
  if (i >= 0) {
    if (!['on', 'off'].includes(argv[i + 1])) throw new Error('--notes wants on or off');
    return argv[i + 1] === 'on';
  }
  if (typeof current.notes === 'boolean') return current.notes;
  if (!tty) return undefined;
  const rl = require('readline').createInterface({ input, output });
  const answer = await new Promise((resolve) => {
    rl.on('close', () => resolve(''));
    rl.question('Optional: the note-taker. Claude writes what you ask for into docs/BACKLOG.md of your project, in your own words,\n' +
      'before it ends its turn. It adds a little work to most turns. Do you want it? [y/N] ', resolve);
  });
  rl.close();
  return /^\s*y(es)?\s*$/i.test(answer);
}

// Is it on? As a plugin the answer is the one Claude Code asked for (userConfig in plugin.json); otherwise config.json says.
function isOn(cfg, plugin) {
  const answer = plugin ? process.env.CLAUDE_PLUGIN_OPTION_NOTES : undefined;
  return answer === undefined ? cfg.notes === true : answer === 'true';
}

module.exports = { MAX_BLOCKS, isAsk, unwritten, readTranscript, reminder, stopReason, choose, isOn };
