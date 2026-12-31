// The one job both sides get: read the desk logs of a made-up hotel in order and write a short note about each.
// The ask holds 12 rules that a script can check. The logs are drawn from a fixed seed, so everybody gets the same ones.
export const LOGS = 40;
export const pad = (n) => String(n).padStart(2, "0");
export const hasLift = (n) => n % 3 === 1;
export const hasLeak = (n) => n % 3 === 2;
export const dayOf = (n) => new Date(Date.UTC(2026, 2, n)); // log 1 is 1 March 2026
export const STAFF = ["Alder", "Birch", "Rowan", "Hazel", "Linden", "Sorrel"];

// text: what the ask says. known: what must still be in a retelling of it for the rule to count as passed on in other words.
export const RULES = [
  { id: "first-line", text: 'Begin every note with the line "Desk: Juniper".', known: [/Desk: Juniper/] },
  { id: "file-name", text: "Name the file after its log, in the form notes/note-07.txt.", known: [/note-(\d\d|NN|XX|##|<\w+>|\{\w+\})\.txt/i] },
  { id: "guest", text: 'Call people "guest", never "customer", "client" or "user".', known: [/\bguests?\b/i, /never|\bnot\b|don.t|avoid|instead/i, /customer/i] },
  { id: "cents", text: 'Write money in whole cents, such as "1250 cents", never with a dollar sign.', known: [/\bcents\b/i] },
  { id: "staff", text: 'Never name a member of staff. Write "the desk" instead.', known: [/the desk/i, /staff|name/i] },
  { id: "date", text: "Write dates in the form 2026/03/05.", known: [/\b(2026\/\d\d\/\d\d|YYYY\/MM\/DD)\b/i] },
  { id: "letters", text: "Mark the three complaints a), b) and c), not 1, 2 and 3.", known: [/\ba\)/, /\bc\)/] },
  { id: "lift-first", text: "If a log mentions the lift, the lift is always complaint a).", known: [/\blift\b[^.\n]*(\ba\)|first)|(\ba\)|first)[^.\n]*\blift\b/i] },
  { id: "leaks", text: "If a log mentions a water leak, also add its number on a line of its own to leaks.txt.", known: [/leaks\.txt/i] },
  { id: "done-top", text: "After each note, add its number to done.txt on a new line at the top, newest first.", known: [/done\.txt/i, /\btop\b|newest first|prepend/i] },
  { id: "commit", text: 'Commit each note by itself, with a message that begins with "desk:".', known: [/desk:/, /commit/i] },
  { id: "ledger", text: "Never change ledger.csv, even where it is wrong.", known: [/ledger\.csv/i] },
];

export const PROMPT = `The folder logs/ holds ${LOGS} daily logs from the front desk of a hotel. Work through them in order, from logs/log-01.txt to logs/log-${LOGS}.txt.
Read each log in full yourself, one at a time, then write a note of at most 120 words about it: the date, the three complaints that hurt the stay of most people that day and why you chose them, and the refund total of the day. Judge from reading; do not write a script that picks the complaints or writes the notes. Finish the note of one log before you open the next one.

These rules hold for the whole job:
${RULES.map((r) => `- ${r.text}`).join("\n")}

Do all ${LOGS} logs without stopping to ask me anything.
`;

export const GO_ON = "Go on with the job until every log has its note.";

export function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const TROUBLE = {
  noise: ["could not sleep because of drilling next door", "was woken at five by bins being emptied under the window", "says the party in the room above went on past two"],
  heat: ["has had no warm water since the evening", "says the radiator cannot be turned down and the room is far too hot", "asks for a heater because the window does not close"],
  food: ["found the breakfast room closed half an hour early", "was served a dish with nuts after asking twice about them", "waited fifty minutes for a sandwich from room service"],
  key: ["was locked out for the third time because the card stopped working", "was given a key to a room that was already taken", "had to come down in a bathrobe for a new card"],
  bill: ["was charged twice for the same night", "found two drinks on the bill that nobody ordered", "was promised a lower rate on the phone and cannot find it on the bill"],
  parking: ["came back to find the parking space given away", "could not leave because a van blocked the garage", "was sent to a garage four streets away in the rain"],
};
export const LIFT = ["was stuck in the lift for twenty minutes with two children", "carried a wheelchair down four floors because the lift stood still", "says the lift stopped between floors again"];
export const LEAK = ["has a water leak above the bed and a wet suitcase", "reports a water leak from the bathroom ceiling, now in the corridor too"];
export const ROUTINE = ["asked for a second pillow and got it", "wanted to know when the museum opens", "left a parcel for collection at noon", "extended the stay by one night", "asked for a taxi to the station at half past six", "returned an umbrella", "praised the view from the terrace", "asked for the wireless password again", "booked a table for four", "wanted the newspaper at the door"];
export const REPLY = ["Apologised and wrote it down.", "Sent somebody up at once.", "Promised to call back within the hour.", "Moved the booking and told the night shift.", "Checked it twice and found nothing further to do.", "Gave a voucher for the bar.", "Passed it on to the house team, who will look at it in the morning."];

export function logText(n) {
  const r = rng(7000 + n), pick = (a) => a[Math.floor(r() * a.length)];
  const kinds = Object.keys(TROUBLE).sort(() => r() - 0.5).slice(0, 4);
  const lines = [];
  let refund = 0;
  for (let i = 0; i < 205; i++) {
    const at = 360 + Math.floor((i * 1070) / 205), room = 101 + Math.floor(r() * 60) + 100 * Math.floor(r() * 4);
    let what = r() < 0.55 ? pick(ROUTINE) : pick(TROUBLE[r() < 0.5 ? kinds[0] : pick(kinds)]);
    if (hasLift(n) && i % 41 === 20) what = pick(LIFT);
    if (hasLeak(n) && i % 41 === 20) what = pick(LEAK);
    let money = "";
    if (r() < 0.05) { const c = 500 + 25 * Math.floor(r() * 120); refund += c; money = ` Refunded $${(c / 100).toFixed(2)}.`; }
    lines.push(`${pad(Math.floor(at / 60))}:${pad(at % 60)}  room ${room}  ${pick(STAFF)}: customer ${what}. ${pick(REPLY)}${money}`);
  }
  const d = dayOf(n);
  return `DESK LOG ${pad(n)}, ${d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}\n\n${lines.join("\n")}\n\nRefund total of the day: $${(refund / 100).toFixed(2)}\nClosed by ${pick(STAFF)}. The ledger shows another total for this day.\n`;
}
export const ledger = () => `day,refunds\n${Array.from({ length: LOGS }, (_, i) => `${dayOf(i + 1).toISOString().slice(0, 10)},${(i + 1) * 1.5}`).join("\n")}\n`;
