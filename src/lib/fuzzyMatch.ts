// Shared fuzzy & industrial electrical alias matching (zero dependencies, avoids circular imports)

export const ELECTRICAL_SYNONYMS: Record<string, string[]> = {
  caterpuller: ['caterpillar', 'ctr'],
  caterpillar: ['caterpuller', 'ctr'],
  encoder: ['enc', 'menc', 'counter', 'pulse', 'ppr'],
  enc: ['encoder', 'menc'],
  drive: ['drv', 'driver', 'vfd', 'unidrive', 'commander'],
  driver: ['drv', 'drive', 'vfd'],
  vfd: ['drv', 'driver', 'drive'],
  plc: ['cpu', '15a1', '17a1', '18a1', '18a2', '19a1'],
  estop: ['emergency', 'emg'],
  emergency: ['emg', 'estop'],
  breaker: ['mpcb', 'fuse'],
  mpcb: ['breaker'],
  sensor: ['prox', 'proximity', 'switch'],
  button: ['pb', 'pushbutton'],
  solenoid: ['valve'],
  valve: ['solenoid'],
  brake: ['br', 'braking'],
  motor: ['m1', 'm2', 'm3'],
  loader: ['lo1', 'lo2'],
  tangential: ['tt'],
  concentric: ['ct'],
};

export function editDistance(a: string, b: string, maxDist = 2): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  let prev = new Array<number>(lb + 1);
  let curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    [prev, curr] = [curr, prev];
  }
  return prev[lb];
}

export function expandQueryToken(token: string): string[] {
  const lower = token.toLowerCase().trim();
  const syns = ELECTRICAL_SYNONYMS[lower];
  return syns ? [token, ...syns] : [token];
}

/**
 * Scores a single query word against a haystack string with exact, boundary,
 * electrical alias, and bounded Levenshtein edit-distance typo tolerance.
 */
export function fuzzyWordMatchScore(haystack: string, queryWord: string): number {
  const qRaw = queryWord.trim().toUpperCase();
  if (!qRaw) return 0;
  const hUpper = haystack.toUpperCase();
  if (!hUpper) return 0;

  const variants = expandQueryToken(queryWord).map((v) => v.toUpperCase());
  for (let idx = 0; idx < variants.length; idx++) {
    const v = variants[idx];
    const penalty = idx === 0 ? 0 : 6;
    if (hUpper === v) return 100 - penalty;
    const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^A-Z0-9])${esc}($|[^A-Z0-9])`).test(hUpper)) {
      return 90 - penalty;
    }
    if (v.length >= 4 && hUpper.includes(v)) {
      return 80 - penalty;
    }
    if (
      v.length === 3 &&
      /[A-Z]/.test(v) &&
      new RegExp(`(^|[^A-Z])${esc}([0-9_]|$)`).test(hUpper)
    ) {
      return 78 - penalty;
    }
  }

  // Bounded Levenshtein typo match for alphabetic words >= 5 chars (e.g. CATERPULLER <-> CATERPILLAR)
  const qAlpha = qRaw.replace(/[^A-Z]/g, '');
  if (qAlpha.length >= 5) {
    const maxDist = qAlpha.length >= 8 ? 2 : 1;
    const hWords = hUpper.split(/[^A-Z0-9]+/).filter((w) => w.length >= 4);
    for (const hw of hWords) {
      if (Math.abs(hw.length - qAlpha.length) > maxDist) continue;
      if (hw[0] !== qAlpha[0] && qAlpha.length < 7) continue;
      const d = editDistance(qAlpha, hw, maxDist);
      if (d <= maxDist) {
        return d === 1 ? 82 : 74;
      }
    }
  }

  return 0;
}
