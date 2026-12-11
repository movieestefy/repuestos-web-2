import { Router, type IRouter } from "express";
import cashbookRouter from "./cashbook";
import reportsRouter from "./reports";
import salesRouter from "./sales";

const router: IRouter = Router();

router.use(cashbookRouter);
router.use(reportsRouter);
router.use(salesRouter);

export default router;
