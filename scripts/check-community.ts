import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ZodType } from 'zod';
import {
  CommunityDraftSchema,
  CommunityLedgerSchema,
  CommunitySubmissionSchema,
  containsPii,
} from '../src/lib/community-submissions';

const ledgerPath = 'config/community-submissions.json';
const rejection = 'Community data rejected. Check the structured fields and privacy rules locally.';

// Never log parser excerpts, submitted keys, Zod errors or input paths. Check the
// wire representation as well: JSON.parse silently drops shadowed duplicate keys.
function checked<T>(input: string, schema: ZodType<T>): T {
  try {
    const value: unknown = JSON.parse(input);
    const json = JSON.stringify(value);
    if (input.replace(/\s/g, '') === json.replace(/\s/g, '') && !containsPii(json)) {
      const parsed = schema.safeParse(value);
      if (parsed.success) return parsed.data;
    }
  } catch {
    // Treat syntax errors and validation failures alike, including in build logs.
  }
  throw new Error(rejection);
}

export function readCommunityLedger() {
  return checked(readFileSync(ledgerPath, 'utf8'), CommunityLedgerSchema);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (!args.length) {
      const { submissions } = readCommunityLedger();
      console.log(
        'Validated %d approved community quotes. Official feeds are separate.',
        submissions.length,
      );
    } else if (args.length === 1 && args[0] === '--draft') {
      checked(readFileSync(0, 'utf8'), CommunityDraftSchema);
      console.log('Draft format accepted locally. Nothing sent, approved or saved.');
    } else if (args.length === 1 && args[0] === '--review') {
      checked(readFileSync(0, 'utf8'), CommunitySubmissionSchema);
      console.log('Review record format accepted locally. Nothing published or saved.');
    } else {
      console.error('Usage: npm run check:community [-- --draft | -- --review] (JSON on stdin)');
      process.exitCode = 1;
    }
  } catch {
    console.error(rejection);
    process.exitCode = 1;
  }
}
