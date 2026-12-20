// Lower bounds are inclusive. These labels are the only accepted wire values.
export const LOAN_BUCKETS = {
  SG: ['Under S$500k', 'S$500k–S$1M', 'S$1M–S$2M', 'S$2M+'],
  JP: ['Under ¥30M', '¥30M–¥50M', '¥50M–¥100M', '¥100M+'],
} as const;
