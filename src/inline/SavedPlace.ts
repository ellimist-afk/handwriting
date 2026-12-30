export const nearSaved = (a: number, b: number, places = 2): boolean => Math.abs(a - b) <= 10 ** -places + 1e-9;
