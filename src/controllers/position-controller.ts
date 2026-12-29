import { Request, Response } from 'express';
import { Persistence } from "../persistence/persistence";
import Position, { POSITION_TABLE_NAME, PositionQueries } from "../entity/position";
import { TimeSeriesService } from '../services/time-series.service';
import { LIQUIDATION_ACTION_TABLE_NAME, LiquidationAction } from '../entity/liquidation-action';
import { LiquidationHelper } from '../helper/liquidation-helper';

// The update runs in the background, so a failure is logged rather than failing the request
const logTimeSeriesError = (error: unknown) => {
    console.error('Error updating time series:', error);
};

const addPosition = async (req: Request, res: Response) => {
    const position: Position = req.body;
    try {
        const [result] = await Persistence.persistEntity<Position>(POSITION_TABLE_NAME, position);
        const newPosition = await Persistence.selectEntityById<Position>(POSITION_TABLE_NAME, (result as any).insertId);
        TimeSeriesService.updateTimeSeries().catch(logTimeSeriesError);
        res.status(200).json(newPosition);
    } catch (error) {
        if (error instanceof Error) {
            res.status(500).send(error.message);
        } else {
            res.status(500).send('An unknown error occurred');  
        }
    }
};

const getAllPositions = async (req: Request, res: Response) => {
    try {
        const positions = await Persistence.selectEntitiesByNamedQuery<Position>(PositionQueries.QUERY_ALL_NON_ZERO_QUANTITY);
        res.status(200).json(positions);
    } catch (error) {
        if (error instanceof Error) {
            res.status(500).send(error.message);
        } else {
            res.status(500).send('An unknown error occurred');
        }
    }
}

const addLiquidationAction = async (req: Request, res: Response) => {
    const { request, error } = LiquidationHelper.parseRequest(req.body);
    if (error) {
        res.status(400).send(error);
        return;
    }

    const positionId = request.position_id;
    // The lot is locked while it is read and updated, so simultaneous sales run one after the other
    const failure = await Persistence.transactional(async () => {
        const position = await Persistence.selectEntityByNamedQuery<Position>(PositionQueries.QUERY_BY_ID_FOR_UPDATE, [positionId]);
        if (!position) {
            return { status: 404, message: `Position with id ${positionId} not found` };
        }

        // The database may return numeric columns as strings
        const held = Number(position.quantity);
        const costBasis = Number(position.cost_basis);
        const remaining = LiquidationHelper.getRemainingQuantity(held, request.quantity_sold);
        if (remaining === null) {
            return {
                status: 400,
                message: `Cannot sell ${request.quantity_sold} oz from position ${positionId}, which holds ${held} oz`
            };
        }

        const costPerOunce = costBasis / held;
        const liquidationAction = {
            ...request,
            gain_loss: request.proceeds - costPerOunce * request.quantity_sold
        } as LiquidationAction;

        position.cost_basis = costPerOunce * remaining;
        position.quantity = remaining;

        await Persistence.updateEntity<Position>(POSITION_TABLE_NAME, position);
        await Persistence.persistEntity<LiquidationAction>(LIQUIDATION_ACTION_TABLE_NAME, liquidationAction);
        return null;
    });

    if (failure) {
        res.status(failure.status).send(failure.message);
        return;
    }

    TimeSeriesService.updateTimeSeries().catch(logTimeSeriesError);
    res.status(200).json({message: `Position with id ${positionId} updated successfully`});
}

export default {
    addPosition,
    getAllPositions,
    addLiquidationAction
};