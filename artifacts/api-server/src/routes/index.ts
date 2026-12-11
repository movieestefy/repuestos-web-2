import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import marketplaceRouter from "./marketplace";
import pricingRouter from "./pricing";
import storageRouter from "./storage";
import uploadRouter from "./upload";
import merchantErpRouter from "./merchant-erp";
import adminFinanceRouter from "./admin-finance";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(marketplaceRouter);
router.use(pricingRouter);
router.use(storageRouter);
router.use(uploadRouter);
router.use(merchantErpRouter);
router.use(adminFinanceRouter);

export default router;
