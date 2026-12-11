import { Router, type IRouter } from "express";
import movementsRouter from "./movements";
import payoutsRouter from "./payouts";
import summaryRouter from "./summary";

const router: IRouter = Router();
router.use(summaryRouter);
router.use(movementsRouter);
router.use(payoutsRouter);

export default router;
