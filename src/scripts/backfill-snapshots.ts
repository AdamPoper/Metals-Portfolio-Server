// Must stay first: other modules read process.env when they are imported
import 'dotenv/config';
import { parseArgs } from 'util';
import { pool } from '../persistence/persistence';
import { backfill, BackfillOptions } from '../services/backfill.service';

// Low on purpose, so that a large run has to be allowed explicitly
const DEFAULT_MAX_REQUESTS = 5;

const readDate = (name: string, value?: string): string | undefined => {
    if (value === undefined) {
        return undefined;
    }
    const date = new Date(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        throw new Error(`--${name} must be a valid date in YYYY-MM-DD format`);
    }
    return value;
}

const readOptions = (): BackfillOptions => {
    const { values } = parseArgs({
        options: {
            from: { type: 'string' },
            to: { type: 'string' },
            'dry-run': { type: 'boolean' },
            'max-requests': { type: 'string' }
        }
    });

    const maxRequests = values['max-requests'] ?? String(DEFAULT_MAX_REQUESTS);
    if (!/^\d+$/.test(maxRequests)) {
        throw new Error('--max-requests must be a whole number');
    }

    return {
        from: readDate('from', values.from),
        to: readDate('to', values.to),
        dryRun: values['dry-run'] ?? false,
        maxRequests: Number(maxRequests)
    };
}

const run = async (): Promise<void> => {
    await backfill(readOptions());
}

run()
    .catch(error => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
