// Exercises travel through the app as strings: "Bench press — 4×8-10". Most
// are sets × reps, but plans also use "3×60s", "5×max", "AMRAP 12min",
// "for time" and "5/3/1 set", so the count can't just be the first number.

const SEP = ' — ';

// A superset letter rides along at the end: "DB row — 3×10 · superset A".
const SUPERSET = /\s*· superset (\w+)$/;

export function parseExercise(str) {
  const i = str.indexOf(SEP);
  if (i < 0) return { name: str.trim(), prescription: '' };
  const rest = str.slice(i + SEP.length);
  const superset = rest.match(SUPERSET)?.[1];
  return {
    name: str.slice(0, i).trim(),
    prescription: rest.replace(SUPERSET, '').trim(),
    ...(superset && { superset }),
  };
}

export function formatExercise(name, prescription, superset) {
  const tail = [prescription, superset && `· superset ${superset}`].filter(Boolean).join(' ');
  return tail ? `${name}${SEP}${tail}` : name;
}

/** "4×8-10" → { sets: 4, target: '8-10' }; null when it isn't sets × something. */
export function splitPrescription(prescription) {
  const m = prescription?.match(/^(\d+)\s*[×x]\s*(.*)$/);
  return m ? { sets: Math.max(1, parseInt(m[1], 10)), target: m[2].trim() } : null;
}

/** How many set rows a prescription calls for. */
export function setCount(prescription) {
  if (!prescription) return 3;
  const split = splitPrescription(prescription);
  if (split) return split.sets;
  if (prescription.startsWith('5/3/1')) return 3;
  return 1;   // "AMRAP 12min", "for time", "10min" — one block of work
}
