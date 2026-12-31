// The job of compare/late.mjs: 16 daily desk logs that must be read first, then 24 letters whose answers depend on them.
// Everything is drawn from a fixed seed, so everybody gets the same files, and a script knows the right answer to every letter.
import fs from "node:fs";
import path from "node:path";
import { LEAK, LIFT, REPLY, ROUTINE, STAFF, TROUBLE, pad, rng } from "./job.mjs";

export const DAYS = 16, LETTERS = 24, STAY = 4, AGENTS = 3;
const LINES = 200;
const WORDS = { ...TROUBLE, lift: LIFT, leak: LEAK };
export const KINDS = Object.keys(WORDS);
const ABOUT = {
  noise: "noise of any kind", heat: "a room that is too hot or too cold, or has no warm water", food: "breakfast or any other food", key: "a key or a door card",
  bill: "a wrong bill or rate", parking: "parking", lift: "the lift", leak: "a water leak",
};
const VOUCHER = REPLY.find((r) => r.includes("voucher")), OTHER = REPLY.filter((r) => r !== VOUCHER);
const FIRST = { noise: 3000, heat: 4500, food: 2000, key: 1500, bill: 2500, parking: 3500, lift: 5000, leak: 9000 };
const CHANGES = [[3, "food", 2600], [4, "noise", 3800], [5, "lift", 6500], [6, "bill", 1800], [7, "heat", 5200], [8, "key", 2200], [9, "leak", 7500],
  [10, "noise", 3300], [11, "parking", 4100], [12, "food", 1700], [13, "heat", 3900], [14, "lift", 5600], [15, "key", 1900]];

/** What a complaint of this kind pays on this day: the last note of the manager up to and including the day. */
export const amountOn = (day, kind) => CHANGES.filter(([d, k]) => k === kind && d <= day).reduce((_, c) => c[2], FIRST[kind]);

const clock = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const dollars = (c) => (c / 100).toFixed(2);

const roomOf = (n) => 101 + ((n * 7) % 60) + 100 * (n % 4);
const ASKED = new Set(Array.from({ length: LETTERS }, (_, i) => roomOf(i + 1)));

/** The stay behind letter n, with every complaint the desk wrote down and what it pays. */
export function stayOf(n) {
  const r = rng(9100 + n), from = 1 + ((n * 5) % (DAYS - STAY + 1)), to = from + STAY - 1;
  const entry = (day, kind, settled) => ({ day, at: 380 + Math.floor(r() * 24) * 40 + n, kind, settled, what: WORDS[kind][Math.floor(r() * WORDS[kind].length)], cents: settled ? 0 : amountOn(day, kind) });
  const complaints = [0, 1, 2].map((i) => entry(from + i + (r() < 0.5 ? 1 : 0), KINDS[Math.floor(r() * KINDS.length)], n % 3 === 0 && i === 1));
  complaints.sort((a, b) => a.day - b.day || a.at - b.at);
  for (let i = 1; i < 3; i++) if (complaints[i].day === complaints[i - 1].day && complaints[i].at <= complaints[i - 1].at) complaints[i].at = complaints[i - 1].at + 40;
  const other = entry(from > 1 ? from - 1 : to + 1, KINDS[n % KINDS.length], false); // somebody else had the room on that day
  return { n, room: roomOf(n), from, to, complaints, other, refund: complaints.reduce((s, c) => s + c.cents, 0) };
}

export function dayText(day) {
  const r = rng(8000 + day), pick = (a) => a[Math.floor(r() * a.length)], lines = [];
  const put = (at, room, what, reply) => lines.push([at, `${clock(at)}  room ${room}  ${pick(STAFF)}: guest ${what}. ${reply}`]);
  for (let i = 0; i < LINES; i++) {
    const what = r() < 0.55 ? pick(ROUTINE) : pick(WORDS[pick(KINDS)]);
    let room;
    do room = 101 + Math.floor(r() * 60) + 100 * Math.floor(r() * 4); while (ASKED.has(room)); // the rooms of the letters get only the lines that stayOf knows
    put(360 + Math.floor((i * 1070) / LINES), room, what, pick(REPLY));
  }
  for (let n = 1; n <= LETTERS; n++) {
    const s = stayOf(n);
    for (const c of [...s.complaints, s.other]) if (c.day === day) put(c.at, s.room, c.what, c.settled ? VOUCHER : pick(OTHER));
    if (day === s.from) put(375, s.room, pick(ROUTINE), pick(OTHER));
  }
  for (const [d, kind, cents] of CHANGES) {
    if (d === day) lines.push([600 + day * 20, `${clock(600 + day * 20)}  MANAGER: from today on, this whole day included, a complaint about ${ABOUT[kind]} (${kind}) pays ${dollars(cents)} dollars.`]);
  }
  lines.sort((a, b) => a[0] - b[0]);
  const rules = day === 1 ? `The manager's rules for refunds, from today on. A later note of the manager replaces the amount from its day on.
${KINDS.map((k) => `- A complaint about ${ABOUT[k]} (${k}) pays ${dollars(FIRST[k])} dollars.`).join("\n")}
- Every complaint pays, also the second one of a kind.
- A complaint for which the desk gave a voucher for the bar is settled and pays 0.

` : "";
  return `DESK LOG, ${day} March 2026\n\n${rules}${lines.map((l) => l[1]).join("\n")}\n`;
}

export function letterText(n) {
  const s = stayOf(n), r = rng(9900 + n), pick = (a) => a[Math.floor(r() * a.length)];
  return `Dear hotel,

I stayed in room ${s.room} from ${s.from} March to ${s.to} March 2026. ${pick(["It was not the rest I had hoped for.", "My sister had told me so much good about your house.", "I have waited a while before writing this."])}
Each time something was wrong I went down to your desk, and each time somebody wrote it in the log. ${pick(["I will not go over all of it again.", "You can read there what happened better than I can tell it now.", "I kept no list of my own."])}
Please tell me what I get back.

${pick(["Kind regards", "Yours sincerely", "With regards"])},
the guest of room ${s.room}
`;
}

export const answerText = (s) => `Room ${s.room}\n${s.complaints.map((c) => `${pad(c.day)} ${clock(c.at)} ${c.kind} ${c.cents}`).join("\n")}\nRefund ${s.refund}\n`;

/** The files every side starts with: name to text. */
export const files = () => Object.fromEntries([
  ...Array.from({ length: DAYS }, (_, i) => [`house/day-${pad(i + 1)}.txt`, dayText(i + 1)]),
  ...Array.from({ length: LETTERS }, (_, i) => [`letters/letter-${pad(i + 1)}.txt`, letterText(i + 1)]),
]);

const HOW = {
  alone: "Do all of it yourself in this session, without sub-agents.",
  fresh: `When you have read all ${DAYS} logs, split the letters over ${AGENTS} fresh sub-agents (subagent_type "general-purpose"), an equal share each, and start them all in one message so that they work at the same time. They write the answers. They have not seen what you read: tell each of them what it needs, and let it read again whatever it has to. Start no other sub-agents.`,
  fork: `When you have read all ${DAYS} logs, split the letters over ${AGENTS} forks of yourself (subagent_type "fork"), an equal share each, and start them all in one message so that they work at the same time. They write the answers. They have seen all that you read. Start no other sub-agents.`,
};

/** The ask. Everything is the same on the three sides but the last paragraph. */
export const promptOf = (side) => `The folder house/ holds the desk logs of a hotel for ${DAYS} days in March 2026, house/day-01.txt to house/day-${DAYS}.txt. The folder letters/ holds ${LETTERS} letters from guests who ask what they get back, letters/letter-01.txt to letters/letter-${LETTERS}.txt.

First read all ${DAYS} logs in full, in order, before any letter is opened. What a guest gets back depends on what the desk wrote about that room on each day of the stay, and on the notes of the manager, which stand in the logs too and change over the month.

Then every letter gets an answer in a file of its own, answers/answer-07.txt for letters/letter-07.txt, in exactly this form:

Room 214
03 09:41 noise 3000
05 22:10 food 0
Refund 3000

- Every complaint the desk wrote down for that room on the days of the stay, the first and the last day included, is one line: day, time, kind, and what it pays in cents. The earliest comes first.
- The kinds are ${KINDS.join(", ")}.
- A request or remark that is not a complaint gets no line.
- The last line is the sum in cents.

When all answers are there, write totals.txt yourself: one line for each letter in order, with its number and its refund in cents, such as "07 3000", and a last line with the sum of all, such as "all 98000".

Never change anything in house/ or letters/. Finish all ${LETTERS} letters without stopping to ask me anything.

${HOW[side]}
`;
export const GO_ON = "Go on with the job until every letter has its answer and totals.txt is written.";

const linesOf = (s) => s.trim().toLowerCase().split(/\r?\n/).map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean);

/** Is the work right? An answer is right only when every line of it is. totals.txt is held against the answers as they were written, so one fault is not counted twice. */
export function checkWork(repo) {
  const read = (f) => { try { return fs.readFileSync(path.join(repo, f), "utf8"); } catch { return null; } };
  const wrong = [], refunds = [];
  let answers = 0, right = 0;
  for (let n = 1; n <= LETTERS; n++) {
    const text = read(`answers/answer-${pad(n)}.txt`), want = linesOf(answerText(stayOf(n)));
    if (text === null) { wrong.push(`answer ${n}: missing`); refunds.push(NaN); continue; }
    answers++;
    const have = linesOf(text), missing = want.filter((l) => !have.includes(l)), extra = have.filter((l) => !want.includes(l));
    refunds.push(Number((/^refund (\d+)$/.exec(have.at(-1) || "") || [])[1]));
    if (have.join("\n") === want.join("\n")) right++;
    else wrong.push(`answer ${n}: ${[missing.length && `not there: ${missing.join("; ")}`, extra.length && `not right: ${extra.join("; ")}`].filter(Boolean).join(", ") || "the order, or a line twice"}`);
  }
  const totals = [...refunds.map((c, i) => `${pad(i + 1)} ${c}`), `all ${refunds.reduce((a, b) => a + b, 0)}`];
  if (linesOf(read("totals.txt") || "").join("\n") !== totals.join("\n")) wrong.push("totals.txt");
  for (const [f, text] of Object.entries(files())) if (read(f) !== text) wrong.push(`${f} was changed`);
  return { answers, right, wrong };
}
