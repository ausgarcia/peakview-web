import { viewpointCount } from './viewshed/plan';

/** Measured on an 8-core computer: loading terrain costs about the same for any hike, scanning grows with its viewpoints. */
const COST = {
  handheld: { perHike: 10, perViewpoint: 0.23 },
  desktop: { perHike: 14, perViewpoint: 0.2 },
};

/** `speed` is how much longer this device takes than the one the costs were measured on. */
export function expectedSeconds(lengthsM: number[], handheld: boolean, speed = 1): number {
  const cost = handheld ? COST.handheld : COST.desktop;
  return speed * lengthsM.reduce((sum, m) => sum + cost.perHike + cost.perViewpoint * viewpointCount(m), 0);
}

/** Leans towards recent hikes, because the connection and battery mode change over time. */
export const learnSpeed = (known: number | null, latest: number) =>
  known === null ? latest : known * 0.7 + latest * 0.3;

export function humanTime(seconds: number): string {
  if (seconds < 55) return `About ${Math.max(5, Math.ceil(seconds / 5) * 5)} seconds`;
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `About ${minutes} min`;
  const rounded = Math.round(minutes / 5) * 5;
  const rest = rounded % 60;
  return `About ${Math.floor(rounded / 60)} hr${rest ? ` ${rest} min` : ''}`;
}
