import { readFileSync } from 'node:fs';
import { CommunityLedgerSchema } from '../src/lib/community-submissions';

const path = 'content/community/submissions.json';
const raw = JSON.parse(readFileSync(path, 'utf8'));
const parsed = CommunityLedgerSchema.parse(raw);

console.log(
  `Validated ${parsed.submissions.length} community-verified submissions in ${path}. Official bank observations remain strictly separate.`,
);
