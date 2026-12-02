// CLI-style: 950 stays 950, 4820 becomes 4.8k, 5000 becomes 5k.
export const tokenLabel = (n: number) =>
  n < 1000 ? String(n) : `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
