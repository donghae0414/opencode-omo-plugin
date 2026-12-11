// senpi builtin/loop-guard/similarity.ts(fd94da8ccd)에서 옮겼다. 동작은 원본과 같다.
// 정규화한 인자 JSON의 문자 bigram Sørensen–Dice 유사도이다. 정규화한 JSON은 구조가 고정되어(키 정렬, 고정 구분자)
// bigram 겹침이 "같은 호출 모양, 조금 다른 값"을 싸게 나타낸다.

type BigramCounts = Map<string, number>

function bigramCounts(text: string): BigramCounts {
  const counts: BigramCounts = new Map()
  for (let i = 0; i < text.length - 1; i++) {
    const gram = text.slice(i, i + 2)
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
  }
  return counts
}

function diceSimilarity(a: BigramCounts, b: BigramCounts): number {
  let totalA = 0
  for (const count of a.values()) totalA += count
  let totalB = 0
  for (const count of b.values()) totalB += count
  if (totalA === 0 && totalB === 0) return 1
  if (totalA === 0 || totalB === 0) return 0
  let intersection = 0
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  for (const [gram, count] of small) {
    const other = large.get(gram)
    if (other !== undefined) intersection += Math.min(count, other)
  }
  return (2 * intersection) / (totalA + totalB)
}

/** 인접한 인자 문자열 쌍마다의 유사도 평균. */
export function meanAdjacentSimilarity(argStrings: readonly string[]): number {
  if (argStrings.length < 2) return 1
  const grams = argStrings.map(bigramCounts)
  let total = 0
  for (let i = 0; i < grams.length - 1; i++) total += diceSimilarity(grams[i]!, grams[i + 1]!)
  return total / (grams.length - 1)
}
