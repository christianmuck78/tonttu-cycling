// Erzeugt Testcodes für die Einstiegsseite und trägt ihre Prüfsummen in js/test-codes.js ein.
//   node tools/codes/make-test-codes.mjs 20 > meine-codes.txt
// Die Codes selbst landen NICHT im Repo (es ist öffentlich), nur die Prüfsummen. Die Ausgabe gut aufheben.
// Einen Code sperren: seine Zeile in js/test-codes.js löschen (die Prüfsumme steht in der Ausgabe daneben).
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const n = Math.max(1, Math.min(500, parseInt(process.argv[2], 10) || 10));
const file = new URL('../../js/test-codes.js', import.meta.url);
const src = readFileSync(file, 'utf8');
const have = new Set(src.match(/[0-9a-f]{64}/g) || []);
const out = [];
while (out.length < n) {
  const code = [...randomBytes(12)].map(x => ABC[x & 31]).join('').replace(/(.{4})(?=.)/g, '$1-');
  const h = createHash('sha256').update('tonttu-test:' + code.replace(/-/g, '')).digest('hex');
  if (!have.has(h)) { have.add(h); out.push([code, h]); }
}
const day = new Date().toISOString().slice(0, 10);
const add = out.map(([, h]) => `  '${h}', // ${day}`).join('\n');
writeFileSync(file, src.replace(/\n\];\s*$/, (have.size > n ? '\n' : '\n') + add + '\n];\n').replace('[\n\n', '[\n'));
console.log(out.map(([c, h], i) => `${String(i + 1).padStart(3)}  ${c}  ${h.slice(0, 12)}`).join('\n'));
