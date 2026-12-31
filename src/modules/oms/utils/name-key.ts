/** Two names that differ only in capitals or spaces are the same name. */
export const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');
