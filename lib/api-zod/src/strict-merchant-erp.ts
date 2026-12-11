import { z } from "zod/v4";
import {
  AddMerchantLedgerPaymentBody,
  AdjustMerchantInventoryBody,
  CreateMerchantLedgerAccountBody,
} from "./generated/api";

export const strictInventoryAdjustmentInput = AdjustMerchantInventoryBody
  .strict()
  .superRefine((input, context) => {
    if (input.quantityDelta === 0) {
      context.addIssue({
        code: "custom",
        path: ["quantityDelta"],
        message: "El cambio de existencias no puede ser cero.",
      });
    }
    if (input.movementType === "purchase" && input.quantityDelta <= 0) {
      context.addIssue({
        code: "custom",
        path: ["quantityDelta"],
        message: "Una compra debe aumentar las existencias.",
      });
    }
    if (input.movementType === "damage" && input.quantityDelta >= 0) {
      context.addIssue({
        code: "custom",
        path: ["quantityDelta"],
        message: "Una baja por daño debe reducir las existencias.",
      });
    }
  });

export const strictMerchantLedgerAccountInput = CreateMerchantLedgerAccountBody
  .strict()
  .superRefine((input, context) => {
    if (input.accountType === "receivable" && (!input.customerId || input.supplierId)) {
      context.addIssue({
        code: "custom",
        path: ["customerId"],
        message: "Una cuenta por cobrar requiere solo un cliente.",
      });
    }
    if (input.accountType === "payable" && (!input.supplierId || input.customerId)) {
      context.addIssue({
        code: "custom",
        path: ["supplierId"],
        message: "Una cuenta por pagar requiere solo un proveedor.",
      });
    }
  });

export const strictMerchantLedgerPaymentInput = AddMerchantLedgerPaymentBody
  .strict()
  .superRefine((input, context) => {
    if (input.method === "cash_usd" && input.currency !== "USD") {
      context.addIssue({
        code: "custom",
        path: ["currency"],
        message: "El efectivo en dólares requiere pagos en USD.",
      });
    }
    if (input.method === "cash_bs" && input.currency !== "Bs") {
      context.addIssue({
        code: "custom",
        path: ["currency"],
        message: "El efectivo en bolívares requiere pagos en Bs.",
      });
    }
  });
