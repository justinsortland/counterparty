// Resolves fromRevNum / toRevNum from raw searchParams + reviews.
export function resolveRevNums(
  rawFrom: string | undefined,
  rawTo: string | undefined,
  sortedRevNums: number[]
): { fromRevNum: number; toRevNum: number } {
  const revNumSet = new Set(sortedRevNums);
  const parsedTo = parseInt(rawTo ?? "", 10);
  const parsedFrom = parseInt(rawFrom ?? "", 10);
  return {
    toRevNum: revNumSet.has(parsedTo) ? parsedTo : sortedRevNums[0],
    fromRevNum: revNumSet.has(parsedFrom) ? parsedFrom : sortedRevNums[1],
  };
}
