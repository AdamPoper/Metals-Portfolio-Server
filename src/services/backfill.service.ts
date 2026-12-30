import * as fs from 'fs';
import * as path from 'path';
import Position, { PositionQueries, PositionTypes } from "../entity/position";
import Snapshot, { SNAPSHOT_TABLE_NAME, SnapshotQueries } from "../entity/snapshot";
import { DateTimeHelper } from "../helper/date-time-helper";
import { Persistence } from "../persistence/persistence";

const METALS_API_KEY = process.env.METALS_API_KEY;
const METALS_API_TIME_SERIES_BASE_URL = 'https://api.metals.dev/v1/timeseries';
const MAX_DAYS_PER_REQUEST = 30;
// metals.dev has no prices before 2017
const EARLIEST_PRICE_DATE = '2017-01-01';
// Recent prices may not be published yet, so a missing one is only remembered after this many days
const DAYS_UNTIL_MISSING_IS_FINAL = 7;
const PRICE_CACHE_PATH = path.join(process.cwd(), '.price-cache.json');

export interface BackfillOptions {
    from?: string; // YYYY-MM-DD
    to?: string; // YYYY-MM-DD
    dryRun: boolean;
    maxRequests: number;
}

interface DayPrices {
    gold: number;
    silver: number;
}

// Keyed by date. null means the API was asked and has no prices for that day
type PriceCache = Record<string, DayPrices | null>;

interface DateRange {
    start: string;
    end: string;
}

interface DayValue {
    date: string;
    value: number;
}

const addDays = (date: string, days: number): string => {
    const result = new Date(`${date}T00:00:00Z`);
    result.setUTCDate(result.getUTCDate() + days);
    return result.toISOString().slice(0, 10);
}

const isWeekend = (date: string): boolean => {
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    return day === 0 || day === 6;
}

// MySQL returns DATE columns as a Date at midnight local time, even though the entities type them as strings
const toDateString = (value: unknown): string => {
    if (value instanceof Date) {
        const month = String(value.getMonth() + 1).padStart(2, '0');
        const day = String(value.getDate()).padStart(2, '0');
        return `${value.getFullYear()}-${month}-${day}`;
    }
    return String(value).slice(0, 10);
}

const getWeekdays = (from: string, to: string): string[] => {
    const days: string[] = [];
    for (let day = from; day <= to; day = addDays(day, 1)) {
        if (!isWeekend(day)) {
            days.push(day);
        }
    }
    return days;
}

// Covers the given days (oldest first) with as few requests as possible
const planRequests = (days: string[]): DateRange[] => {
    const ranges: DateRange[] = [];
    for (const day of days) {
        const current = ranges[ranges.length - 1];
        if (current && day <= addDays(current.start, MAX_DAYS_PER_REQUEST - 1)) {
            current.end = day;
        } else {
            ranges.push({ start: day, end: day });
        }
    }
    return ranges;
}

const loadPriceCache = (): PriceCache => {
    return fs.existsSync(PRICE_CACHE_PATH) ? JSON.parse(fs.readFileSync(PRICE_CACHE_PATH, 'utf-8')) : {};
}

const fetchTimeSeries = async ({ start, end }: DateRange): Promise<Record<string, any>> => {
    if (!METALS_API_KEY) {
        throw new Error('METALS_API_KEY is not set');
    }

    const url = `${METALS_API_TIME_SERIES_BASE_URL}?api_key=${METALS_API_KEY}&start_date=${start}&end_date=${end}`;
    const response = await fetch(url);
    const data: any = await response.json().catch(() => null);
    if (!response.ok || !data?.rates) {
        const reason = data?.error_message ?? `HTTP ${response.status}`;
        throw new Error(`Failed to fetch prices for ${start} to ${end}: ${reason}`);
    }
    return data.rates;
}

const isValidPrice = (price: unknown): price is number => {
    return typeof price === 'number' && Number.isFinite(price) && price > 0;
}

// Every day is requested at most once. The cache is saved after each request, so a failed run can pick up where it stopped
const getPrices = async (days: string[], today: string, maxRequests: number): Promise<PriceCache> => {
    const cache = loadPriceCache();
    const requests = planRequests(days.filter(day => cache[day] === undefined));
    console.log(`API requests needed: ${requests.length}`);
    if (requests.length > maxRequests) {
        throw new Error(
            `This needs ${requests.length} API requests but the limit is ${maxRequests}. ` +
            `Nothing was requested. To allow it, add --max-requests ${requests.length}`
        );
    }

    const missingIsFinalBefore = addDays(today, -DAYS_UNTIL_MISSING_IS_FINAL);
    for (const request of requests) {
        console.log(`Fetching ${request.start} to ${request.end}`);
        const rates = await fetchTimeSeries(request);
        for (const day of getWeekdays(request.start, request.end)) {
            const { gold, silver } = rates[day]?.metals ?? {};
            if (isValidPrice(gold) && isValidPrice(silver)) {
                cache[day] = { gold, silver };
            } else if (day < missingIsFinalBefore) {
                cache[day] = null;
            }
        }
        fs.writeFileSync(PRICE_CACHE_PATH, JSON.stringify(cache, null, 2));
    }
    return cache;
}

const calculateValue = (date: string, positions: Position[], prices: DayPrices): number => {
    return positions
        .filter(position => toDateString(position.acquired) <= date)
        .reduce((sum, position) => {
            const price = position.type === PositionTypes.GOLD ? prices.gold : prices.silver;
            return sum + Number(position.quantity) * price;
        }, 0);
}

const saveValues = async (values: DayValue[], existing: Map<string, Snapshot[]>): Promise<void> => {
    await Persistence.transactional(async () => {
        const newSnapshots: Partial<Snapshot>[] = [];
        for (const { date, value } of values) {
            const snapshots = existing.get(date);
            if (!snapshots) {
                newSnapshots.push({ snap_date: date, value } as Partial<Snapshot>);
                continue;
            }
            for (const snapshot of snapshots) {
                await Persistence.updateEntity<Snapshot>(SNAPSHOT_TABLE_NAME, { id: snapshot.id, value } as Partial<Snapshot>);
            }
        }
        await Persistence.persistEntities<Snapshot>(SNAPSHOT_TABLE_NAME, newSnapshots);
    });
}

/**
 * Rebuilds the portfolio snapshot of every past weekday from historical prices and the lots held that day.
 * Sales are not taken into account: each lot counts at its current quantity since it was acquired.
 */
export const backfill = async (options: BackfillOptions): Promise<void> => {
    const positions = await Persistence.selectEntitiesByNamedQuery<Position>(PositionQueries.QUERY_ALL_NON_ZERO_QUANTITY);
    if (positions.length === 0) {
        console.log('There are no positions to build snapshots from');
        return;
    }

    // Today is left to the live job
    const today = DateTimeHelper.getCurrentEasternDateString();
    const yesterday = addDays(today, -1);
    const earliestAcquired = positions.map(position => toDateString(position.acquired)).sort()[0];

    // YYYY-MM-DD strings sort by date, so the last one is the latest
    const from = [earliestAcquired, EARLIEST_PRICE_DATE, options.from ?? ''].sort()[2];
    const to = [yesterday, options.to ?? yesterday].sort()[0];
    const days = getWeekdays(from, to);
    if (days.length === 0) {
        console.log(`There are no weekdays to fill from ${from} to ${to}`);
        return;
    }
    console.log(`Earliest lot: ${earliestAcquired}. Filling ${days.length} weekdays from ${days[0]} to ${days[days.length - 1]}`);

    const prices = await getPrices(days, today, options.maxRequests);
    const missing = days.filter(day => !prices[day]);
    const values = days
        .filter(day => prices[day])
        .map(date => ({ date, value: calculateValue(date, positions, prices[date]) }));

    const existing = new Map<string, Snapshot[]>();
    for (const snapshot of await Persistence.selectEntitiesByNamedQuery<Snapshot>(SnapshotQueries.QUERY_BY_DATE_RANGE, [from, to])) {
        const date = toDateString(snapshot.snap_date);
        existing.set(date, [...(existing.get(date) ?? []), snapshot]);
    }

    if (options.dryRun) {
        for (const { date, value } of values) {
            const current = existing.get(date)?.map(snapshot => Number(snapshot.value).toFixed(2)).join(', ') ?? 'none';
            console.log(`${date}  ${current} -> ${value.toFixed(2)}`);
        }
    } else {
        await saveValues(values, existing);
    }

    const replaced = values.filter(({ date }) => existing.has(date)).length;
    const summary = `${values.length - replaced} days added, ${replaced} days replaced`;
    console.log(options.dryRun ? `Dry run, nothing saved. Would be: ${summary}` : `Saved: ${summary}`);
    if (missing.length > 0) {
        console.log(`Skipped ${missing.length} days with no prices: ${missing.join(', ')}`);
    }
    const weekends = [...existing.keys()].filter(isWeekend).length;
    if (weekends > 0) {
        console.log(`Left ${weekends} existing weekend snapshots unchanged`);
    }
}
