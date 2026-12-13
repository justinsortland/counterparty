// Joins a project's address and jurisdiction without repeating the city and state.
// Any note on the jurisdiction, such as "(fictional)", is kept. When the address
// does not end with the jurisdiction's place name, both are returned unchanged.
export function formatProjectLocation(address: string, jurisdiction: string): string[] {
  const [, place, note] = jurisdiction.trim().match(/^(.*?)\s*(\([^()]*\))?$/)!;
  const ending = address.trim().replace(/(,\s*USA)?$/i, "").replace(/\s+\d{5}(-\d{4})?$/, "");
  const repeats = place !== "" && `, ${ending.toLowerCase()}`.endsWith(`, ${place.toLowerCase()}`);
  if (!repeats) return [address, jurisdiction];
  return [note ? `${address.trim()} ${note}` : address];
}
