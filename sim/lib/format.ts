// Formato de números, dinero, porcentajes y horas en español para todo el tablero.
//
// Por qué no `toLocaleString()`: sin región explícita el resultado depende de la configuración del servidor (Node) y
// del navegador, y si difieren React da un error de hidratación (#418). Y con región "es" Intl no agrupa los números
// de 4 cifras (2347 en vez de 2.347). Aquí todo es determinista y no depende de ICU:
//   fmtInt(2347) → "2.347"      fmtNum(93.25, 1) → "93,3"      fmtUSD(2347) → "US$ 2.347"
//   fmtPct(93.3) → "93,3 %"     fmtPct(0.933, 1, true) → "93,3 %"    fmtSigned(-7) → "−7"
//   fmtHM("2027-01-23T14:30:00-06:00") → "14:30" (hora local tal como viene, sin convertir zona)
//   plural(1, "reclamo abierto", "reclamos abiertos") → "1 reclamo abierto"
// Valores nulos o no numéricos → "—" (nunca "null", "undefined" ni "NaN" en pantalla).

export const DASH = "—";
const MINUS = "−"; // U+2212: el signo menos tipográfico, no el guion

type Num = number | null | undefined;

const ok = (n: Num): n is number => typeof n === "number" && Number.isFinite(n);

function group(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Número con `decimals` decimales, punto de miles y coma decimal. */
export function fmtNum(n: Num, decimals = 0): string {
  if (!ok(n)) return DASH;
  const neg = n < 0;
  const [i, d] = Math.abs(n).toFixed(decimals).split(".");
  const body = group(i) + (d ? `,${d}` : "");
  return neg && /[1-9]/.test(body) ? MINUS + body : body;
}

/** Entero redondeado con punto de miles: 2347 → "2.347". */
export const fmtInt = (n: Num): string => fmtNum(ok(n) ? Math.round(n) : n, 0);

/** Dólares: fmtUSD(2347) → "US$ 2.347"; fmtUSD(-20) → "−US$ 20"; con `signed`, "+US$ 20". */
export function fmtUSD(n: Num, decimals = 0, signed = false): string {
  if (!ok(n)) return DASH;
  const abs = fmtNum(Math.abs(n), decimals);
  const sign = n < 0 && /[1-9]/.test(abs) ? MINUS : signed && n > 0 ? "+" : "";
  return `${sign}US$ ${abs}`;
}

/** Porcentaje: fmtPct(93.3) → "93,3 %". Con `ratio` = true el valor viene en 0..1 (0.933 → "93,3 %"). */
export function fmtPct(n: Num, decimals = 1, ratio = false): string {
  if (!ok(n)) return DASH;
  return `${fmtNum(ratio ? n * 100 : n, decimals)}\u00a0%`;
}

/** Entero con signo explícito: +5 / −7 / 0. */
export function fmtSigned(n: Num): string {
  if (!ok(n)) return DASH;
  const r = Math.round(n);
  return r > 0 ? `+${fmtInt(r)}` : r < 0 ? `${MINUS}${fmtInt(-r)}` : "0";
}

/** Demora en minutos para un tablero: +12′, −7′ o «a tiempo». */
export function fmtDelay(min: Num, onTime = "a tiempo"): string {
  if (!ok(min)) return DASH;
  const r = Math.round(min);
  return r === 0 ? onTime : `${fmtSigned(r)}′`;
}

/** "HH:MM" de un ISO con hora local ("2027-01-23T14:30:00-06:00" → "14:30"); si ya es "HH:MM", igual. */
export function fmtHM(iso: string | null | undefined, fallback = "--:--"): string {
  if (!iso) return fallback;
  const m = /(?:T|^|\s)(\d{2}):(\d{2})/.exec(iso);
  return m ? `${m[1]}:${m[2]}` : fallback;
}

/** Fecha corta "23-01-2027" de un ISO (sin convertir zona). */
export function fmtDate(iso: string | null | undefined): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  return m ? `${m[3]}-${m[2]}-${m[1]}` : DASH;
}

/** Concordancia: plural(1, "reclamo abierto", "reclamos abiertos") → "1 reclamo abierto". */
export function plural(n: Num, one: string, many: string): string {
  const v = ok(n) ? n : 0;
  return `${fmtInt(v)} ${Math.abs(v) === 1 ? one : many}`;
}

/** Texto seguro: nunca "null", "undefined", "none" ni "NaN" en pantalla. */
export function txt(v: unknown, fallback = DASH): string {
  if (v === null || v === undefined) return fallback;
  if (typeof v === "number") return Number.isFinite(v) ? fmtNum(v, Number.isInteger(v) ? 0 : 1) : fallback;
  const s = String(v).trim();
  return !s || /^(none|null|undefined|nan)$/i.test(s) ? fallback : s;
}
