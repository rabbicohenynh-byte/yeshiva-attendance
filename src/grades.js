// The yeshiva has one class per grade, so a "class" is identified by its grade.
// "9", "9th", "Grade 9" -> "9";  "K", "Kindergarten" -> "K"; anything else is kept as typed.
export function normGrade(v) {
  const t = String(v ?? '').trim();
  const s = t.toLowerCase().replace(/\b(grade|gr\.?|class)\b/g, '').trim();
  const m = /^(\d{1,2})\s*(st|nd|rd|th)?$/.exec(s);
  if (m) return String(Number(m[1]));
  if (/^(k|kg|kinder|kindergarten)$/.test(s)) return 'K';
  return t;
}
const ord = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
export function gradeLabel(g) {
  g = normGrade(g);
  if (/^\d+$/.test(g)) return `${ord(Number(g))} Grade`;
  if (g === 'K') return 'Kindergarten';
  return g;
}
// Order: pre-school, K, 1, 2, 3 ... then anything else alphabetically.
export function gradeKey(g) {
  g = normGrade(g);
  if (/^\d+$/.test(g)) return Number(g);
  if (g === 'K') return 0;
  if (/pre|nursery/i.test(g)) return -1;
  return 1000;
}
export const byGrade = (a, b) => gradeKey(a.grade) - gradeKey(b.grade) || String(a.grade).localeCompare(String(b.grade));
