// A repeatable shuffle for multiple-choice options, kept apart from React so it can be tested.

/** Returns 0…n-1 in an order that looks random but is always the same for the same seed, so options stay put when you come back. */
export function shuffled(n: number, seed: string): number[] {
  let h = 2166136261; // FNV-1a hash of the seed, the starting state of mulberry32
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const random = () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}
