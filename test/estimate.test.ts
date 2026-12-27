import { describe, expect, it } from 'vitest';
import { expectedSeconds, humanTime, learnSpeed } from '../src/estimate';

describe('time estimate', () => {
  it('adds up hikes, and stops growing once a hike has the most viewpoints', () => {
    const one = expectedSeconds([8_000], true);
    expect(expectedSeconds([8_000, 8_000], true)).toBeCloseTo(one * 2);
    expect(expectedSeconds([16_000], true)).toBeGreaterThan(one);
    expect(expectedSeconds([80_000], true)).toBe(expectedSeconds([40_000], true));
    expect(expectedSeconds([8_000], true, 3)).toBeCloseTo(one * 3);
  });

  it('starts from the first measurement and then moves towards later ones', () => {
    expect(learnSpeed(null, 2)).toBe(2);
    expect(learnSpeed(2, 4)).toBeCloseTo(2.6);
  });

  it('reads naturally at every size', () => {
    expect([2, 41, 58, 89, 754, 3590, 4210, 9000].map(humanTime)).toEqual([
      'About 5 seconds', 'About 45 seconds', 'About 1 min', 'About 1 min', 'About 13 min',
      'About 1 hr', 'About 1 hr 10 min', 'About 2 hr 30 min',
    ]);
  });
});
