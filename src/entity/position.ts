import { RowDataPacket } from "mysql2";
import GenericEntity from "./generic-entity";

export const POSITION_TABLE_NAME = "portfolio_position";

export enum PositionTypes {
    GOLD = 0,
    SILVER = 1
}

export default interface Position extends GenericEntity, RowDataPacket {
    id: number;
    type: number;
    quantity: number;
    acquired: string;
    cost_basis: number;
}

export const PositionQueries = {
    QUERY_ALL: `SELECT * FROM ${POSITION_TABLE_NAME}`,
    QUERY_ALL_NON_ZERO_QUANTITY: `SELECT * FROM ${POSITION_TABLE_NAME} WHERE quantity > 0`,
    // Locks the row until the surrounding transaction ends
    QUERY_BY_ID_FOR_UPDATE: `SELECT * FROM ${POSITION_TABLE_NAME} WHERE id = ? FOR UPDATE`,
}