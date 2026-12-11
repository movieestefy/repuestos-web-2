import { Router, type IRouter } from "express";
import customersRouter from "./customers";
import inventoryRouter from "./inventory";
import ledgerRouter from "./ledger";
import posRouter from "./pos";
import suppliersRouter from "./suppliers";

const router: IRouter = Router();
router.use(customersRouter);
router.use(suppliersRouter);
router.use(inventoryRouter);
router.use(ledgerRouter);
router.use(posRouter);

export default router;
