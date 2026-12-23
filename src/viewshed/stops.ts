/** Selectable sight distances in km. A cell stores the first stop at which it becomes visible. */
export const HAZE_STOPS_KM = [
  1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 100, 120, 140, 160, 200, 250, 300,
];
export const MAX_RANGE_M = HAZE_STOPS_KM[HAZE_STOPS_KM.length - 1] * 1000;
/** Cell value for "hidden at every distance". Real bands are 1-based stop indexes. */
export const UNSEEN = 0;
