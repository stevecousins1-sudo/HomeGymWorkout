// Supersets: exercises alternated set for set, resting only after each round.
//
// Members sit next to each other and share a letter in `ex.superset`; there is
// no separate group object, so a superset survives everything an exercise does
// (drafts, history, templates). Every function returns a tidy list: a letter
// with nobody beside it is dropped and the rest are relabelled in order.

function withoutGroup(ex) {
  const copy = { ...ex };
  delete copy.superset;
  return copy;
}

const sameGroup = (a, b) => !!a?.superset && a.superset === b?.superset;

/** Drop groups of one, and letter each run of members A, B, C… from the top. */
export function tidy(exercises) {
  let group = -1;
  return exercises.map((ex, i) => {
    const joinsPrev = sameGroup(ex, exercises[i - 1]);
    if (!joinsPrev && !sameGroup(ex, exercises[i + 1])) {
      return 'superset' in ex ? withoutGroup(ex) : ex;
    }
    if (!joinsPrev) group += 1;
    return { ...ex, superset: String.fromCharCode(65 + group) };
  });
}

/** Indexes of everything supersetted with `i`, itself included. */
export function groupOf(exercises, i) {
  let from = i, to = i;
  while (sameGroup(exercises[from], exercises[from - 1])) from -= 1;
  while (sameGroup(exercises[to], exercises[to + 1])) to += 1;
  return Array.from({ length: to - from + 1 }, (_, k) => from + k);
}

/** "A1", "A2"… or null outside a superset. */
export function supersetLabel(exercises, i) {
  const group = groupOf(exercises, i);
  return group.length > 1 ? `${exercises[i].superset}${group.indexOf(i) + 1}` : null;
}

/** Bring `other` into `anchor`'s superset. The anchor may shift, so it's returned. */
export function link(exercises, anchor, other) {
  const item = exercises[other];
  const group = groupOf(exercises, anchor);
  const id = '~joining';
  const marked = exercises.map((ex, i) => (group.includes(i) ? { ...ex, superset: id } : ex));
  marked.splice(other, 1);
  const shift = other < anchor ? 1 : 0;
  marked.splice(group[group.length - 1] + 1 - shift, 0, { ...item, superset: id });
  return { exercises: tidy(marked), anchor: anchor - shift };
}

/** Take `member` out, placing it just after the superset it left. */
export function unlink(exercises, anchor, member) {
  const group = groupOf(exercises, member);
  const next = [...exercises];
  const [item] = next.splice(member, 1);
  next.splice(group[group.length - 1], 0, withoutGroup(item));
  return { exercises: tidy(next), anchor: member < anchor && group.includes(anchor) ? anchor - 1 : anchor };
}

/** Break a superset between `i` and the exercise after it, moving nothing. */
export function split(exercises, i) {
  const after = groupOf(exercises, i).filter(k => k > i);
  return tidy(exercises.map((ex, k) => (after.includes(k) ? { ...ex, superset: '~split' } : ex)));
}

/** Reorder. Dropped between two members, an exercise joins their superset. */
export function move(exercises, from, to) {
  const next = [...exercises];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  if (sameGroup(next[to - 1], next[to + 1])) next[to] = { ...item, superset: next[to - 1].superset };
  return tidy(next);
}

/**
 * Having just ticked set `setIdx` of exercise `i`: the next exercise still owed
 * a set this round, or null when the round is complete and it's time to rest.
 */
export function nextInRound(exercises, i, setIdx) {
  const group = groupOf(exercises, i);
  const at = group.indexOf(i);
  const order = [...group.slice(at + 1), ...group.slice(0, at)];
  return order.find(k => exercises[k].sets[setIdx] && !exercises[k].sets[setIdx].done) ?? null;
}
