import { LiquidationAction } from "../entity/liquidation-action";

export type LiquidationRequest = Pick<LiquidationAction, 'position_id' | 'quantity_sold' | 'proceeds' | 'sale_date'>;

export class LiquidationHelper {

    private constructor() {}

    // Absorbs floating point error, e.g. 0.3 - 0.1 = 0.19999999999999998
    private static readonly QUANTITY_TOLERANCE = 1e-9;

    /**
     * Returns only the known fields, or a message describing the first invalid one.
     * Numeric strings are accepted because the UI sends position_id as a string.
     */
    static parseRequest(body: any): { request?: LiquidationRequest, error?: string } {
        const position_id = this.toNumber(body?.position_id);
        const quantity_sold = this.toNumber(body?.quantity_sold);
        const proceeds = this.toNumber(body?.proceeds);
        const sale_date = body?.sale_date;

        if (!Number.isSafeInteger(position_id) || position_id <= 0) {
            return { error: 'position_id must be a positive whole number' };
        }
        if (!Number.isFinite(quantity_sold) || quantity_sold <= 0) {
            return { error: 'quantity_sold must be a number greater than 0' };
        }
        if (!Number.isFinite(proceeds) || proceeds < 0) {
            return { error: 'proceeds must be a number that is 0 or greater' };
        }
        if (!this.isValidDate(sale_date)) {
            return { error: 'sale_date must be a valid date in YYYY-MM-DD format' };
        }

        return { request: { position_id, quantity_sold, proceeds, sale_date } };
    }

    /**
     * Returns the quantity left after a sale, or null if the sale exceeds what is held.
     */
    static getRemainingQuantity(held: number, sold: number): number | null {
        const remaining = held - sold;
        if (held <= 0 || remaining < -this.QUANTITY_TOLERANCE) {
            return null;
        }
        return remaining <= this.QUANTITY_TOLERANCE ? 0 : remaining;
    }

    private static toNumber(value: unknown): number {
        if (typeof value === 'number') {
            return value;
        }
        return typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    }

    private static isValidDate(value: unknown): value is string {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
            return false;
        }
        // The round trip rejects dates that roll over, such as 2026-02-30
        const date = new Date(`${value}T00:00:00Z`);
        return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    }
}
