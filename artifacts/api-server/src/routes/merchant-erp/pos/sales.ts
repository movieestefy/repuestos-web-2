import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { and, count, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import {
  AddMerchantPosSalePaymentBody,
  AddMerchantPosSalePaymentParams,
  AddMerchantPosSalePaymentResponse,
  CreateMerchantPosSaleBody,
  CreateMerchantPosSaleResponse,
  GetMerchantPosSaleParams,
  GetMerchantPosSaleResponse,
  ListMerchantPosSalesQueryParams,
  ListMerchantPosSalesResponse,
} from "@workspace/api-zod";
import {
  db,
  exchangeRatesTable,
  merchantCashbookEntriesTable,
  merchantCustomersTable,
  merchantInventoryMovementsTable,
  merchantInventoryVariantsTable,
  merchantLedgerAccountsTable,
  merchantLedgerPaymentsTable,
  merchantPosPaymentsTable,
  merchantPosSaleItemsTable,
  merchantPosSalesTable,
  priceMarkupRulesTable,
  productsTable,
} from "@workspace/db";
import { adminLimiter } from "../../../middlewares/rateLimiters";
import { invalidateProductsCache } from "../../../lib/cache";
import { calculatePublicPrice, resolveMarkupPercent } from "../../../lib/pricing";
import { requireAuth } from "../../auth";
import { getMerchantScope, roundUsd } from "../shared";
import { loadPosSale, MAX_STORED_AMOUNT, resolveDateRange, serializePosSale, utcToday } from "./shared";

const router: IRouter = Router();

router.get("/merchant/pos/sales", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = ListMerchantPosSalesQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Los filtros de ventas no son válidos." });
    return;
  }
  const range = resolveDateRange(parsed.data.startDate, parsed.data.endDate);
  if (!range) {
    res.status(400).json({ error: "El rango debe ser válido y no puede superar 367 días." });
    return;
  }
  try {
    const filters = [
      eq(merchantPosSalesTable.merchantId, scope.merchantId),
      gte(merchantPosSalesTable.createdAt, range.start),
      lte(merchantPosSalesTable.createdAt, range.end),
    ];
    const search = parsed.data.search?.trim();
    if (search) {
      filters.push(or(
        ilike(merchantPosSalesTable.saleNumber, `%${search}%`),
        ilike(merchantPosSalesTable.customerName, `%${search}%`),
        ilike(merchantPosSalesTable.customerPhone, `%${search}%`),
      )!);
    }
    if (parsed.data.status) filters.push(eq(merchantPosSalesTable.status, parsed.data.status));
    const page = parsed.data.page ?? 1;
    const pageSize = parsed.data.pageSize ?? 12;
    const [rows, totalRows] = await Promise.all([
      db.select().from(merchantPosSalesTable)
        .where(and(...filters))
        .orderBy(desc(merchantPosSalesTable.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db.select({ value: count() }).from(merchantPosSalesTable).where(and(...filters)),
    ]);
    const saleIds = rows.map((row) => row.id);
    const [items, payments] = saleIds.length ? await Promise.all([
      db.select().from(merchantPosSaleItemsTable)
        .where(and(
          eq(merchantPosSaleItemsTable.merchantId, scope.merchantId),
          inArray(merchantPosSaleItemsTable.saleId, saleIds),
        )),
      db.select().from(merchantPosPaymentsTable)
        .where(and(
          eq(merchantPosPaymentsTable.merchantId, scope.merchantId),
          inArray(merchantPosPaymentsTable.saleId, saleIds),
        ))
        .orderBy(desc(merchantPosPaymentsTable.createdAt)),
    ]) : [[], []];
    const itemsBySale = new Map<string, typeof items>();
    const paymentsBySale = new Map<string, typeof payments>();
    for (const item of items) itemsBySale.set(item.saleId, [...(itemsBySale.get(item.saleId) ?? []), item]);
    for (const payment of payments) paymentsBySale.set(payment.saleId, [...(paymentsBySale.get(payment.saleId) ?? []), payment]);
    res.json(ListMerchantPosSalesResponse.parse({
      items: rows.map((sale) => serializePosSale(sale, itemsBySale.get(sale.id) ?? [], paymentsBySale.get(sale.id) ?? [])),
      page,
      pageSize,
      total: Number(totalRows[0]?.value ?? 0),
      totalPages: Math.max(1, Math.ceil(Number(totalRows[0]?.value ?? 0) / pageSize)),
    }));
  } catch (error) {
    next(error);
  }
});

router.post("/merchant/pos/sales", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = CreateMerchantPosSaleBody.strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa los artículos, cantidades, cliente y pagos de la venta." });
    return;
  }
  const paymentMethods = new Set(["cash_usd", "cash_bs", "mobile_payment", "bank_transfer", "zelle", "binance_usdt", "pos", "other"]);
  const itemsByKey = new Map<string, { productId: string; variantId?: string; quantity: number }>();
  for (const line of parsed.data.items) {
    const key = `${line.productId}:${line.variantId ?? ""}`;
    const existing = itemsByKey.get(key);
    const quantity = (existing?.quantity ?? 0) + line.quantity;
    if (quantity > 1000) {
      res.status(400).json({ error: "La cantidad por artículo supera el límite permitido." });
      return;
    }
    itemsByKey.set(key, { productId: line.productId, variantId: line.variantId, quantity });
  }
  for (const payment of parsed.data.payments ?? []) {
    if (!paymentMethods.has(payment.method) ||
        (payment.method === "cash_usd" && payment.currency !== "USD") ||
        (payment.method === "cash_bs" && payment.currency !== "Bs")) {
      res.status(400).json({ error: "El método de pago no corresponde con la moneda seleccionada." });
      return;
    }
  }

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '4s'`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${scope.merchantId}:${parsed.data.idempotencyKey}`}, 0))`);
      const [existingSale] = await tx.select({ id: merchantPosSalesTable.id })
        .from(merchantPosSalesTable)
        .where(and(
          eq(merchantPosSalesTable.merchantId, scope.merchantId),
          eq(merchantPosSalesTable.idempotencyKey, parsed.data.idempotencyKey),
        ))
        .limit(1);
      if (existingSale) return { saleId: existingSale.id, created: false };
      const [rateRow] = await tx.select({ value: exchangeRatesTable.value }).from(exchangeRatesTable)
        .where(eq(exchangeRatesTable.effectiveDate, utcToday()))
        .limit(1);
      if (!rateRow || Number(rateRow.value) <= 0) {
        return { error: "No hay una tasa del día válida para registrar la venta.", status: 503 as const };
      }
      const exchangeRate = Number(rateRow.value);
      const customerId = parsed.data.customerId ?? null;
      let customer: typeof merchantCustomersTable.$inferSelect | null = null;
      if (customerId) {
        const [row] = await tx.select().from(merchantCustomersTable)
          .where(and(
            eq(merchantCustomersTable.id, customerId),
            eq(merchantCustomersTable.merchantId, scope.merchantId),
          ))
          .for("update")
          .limit(1);
        if (!row) return { error: "El cliente no pertenece a este comercio.", status: 404 as const };
        customer = row;
      }

      const productIds = [...new Set([...itemsByKey.values()].map((item) => item.productId))].sort();
      const products = new Map<string, typeof productsTable.$inferSelect>();
      for (const productId of productIds) {
        const [product] = await tx.select().from(productsTable)
          .where(and(
            eq(productsTable.id, productId),
            eq(productsTable.merchantId, scope.merchantId),
          ))
          .for("update")
          .limit(1);
        if (!product) return { error: "Uno de los artículos no pertenece a este comercio.", status: 404 as const };
        products.set(productId, product);
      }

      const variantIds = [...new Set([...itemsByKey.values()].map((item) => item.variantId).filter((id): id is string => Boolean(id)))].sort();
      const variants = new Map<string, typeof merchantInventoryVariantsTable.$inferSelect>();
      for (const variantId of variantIds) {
        const [variant] = await tx.select().from(merchantInventoryVariantsTable)
          .where(and(
            eq(merchantInventoryVariantsTable.id, variantId),
            eq(merchantInventoryVariantsTable.merchantId, scope.merchantId),
          ))
          .for("update")
          .limit(1);
        if (!variant || !products.has(variant.productId)) {
          return { error: "Una de las variantes no pertenece a este comercio.", status: 404 as const };
        }
        if (!variant.isActive) return { error: `La variante ${variant.sku} está inactiva.`, status: 409 as const };
        variants.set(variantId, variant);
      }
      const rules = await tx.select().from(priceMarkupRulesTable).where(eq(priceMarkupRulesTable.isActive, true));

      const lines = [...itemsByKey.values()].map((line) => {
        const product = products.get(line.productId)!;
        const variant = line.variantId ? variants.get(line.variantId) : undefined;
        if (variant && variant.productId !== product.id) {
          throw Object.assign(new Error("La variante no corresponde al producto seleccionado."), { statusCode: 400 });
        }
        const stock = variant?.stock ?? product.stock;
        if (stock < line.quantity) {
          throw Object.assign(new Error(`Stock insuficiente para ${variant?.sku ?? product.sku}. Disponible: ${stock}.`), { statusCode: 409 });
        }
        const baseUnitPriceUsd = Number(variant?.basePriceUsd ?? product.basePriceUsd);
        const markupPercent = variant
          ? resolveMarkupPercent({ sku: variant.sku, name: product.name, category: product.category }, rules)
          : Number(product.markupPercent);
        const unitPriceUsd = variant
          ? calculatePublicPrice(baseUnitPriceUsd, markupPercent)
          : Number(product.priceUsd);
        const subtotalUsd = roundUsd(unitPriceUsd * line.quantity);
        const variantLabel = variant
          ? [variant.brand, variant.measure, variant.side, variant.size, variant.color, variant.condition].filter(Boolean).join(" ")
          : "";
        return {
          product,
          variant,
          quantity: line.quantity,
          productName: variantLabel ? `${product.name} · ${variantLabel}` : product.name,
          sku: variant?.sku ?? product.sku,
          baseUnitPriceUsd,
          unitPriceUsd,
          subtotalUsd,
          costUsd: roundUsd(baseUnitPriceUsd * line.quantity),
          markupPercent,
        };
      });
      const grossTotalUsd = roundUsd(lines.reduce((sum, line) => sum + line.subtotalUsd, 0));
      const discountPercent = parsed.data.discountPercent ?? 0;
      const discountUsd = roundUsd(grossTotalUsd * discountPercent / 100);
      const totalUsd = roundUsd(grossTotalUsd - discountUsd);
      const totalBs = roundUsd(totalUsd * exchangeRate);
      if (totalUsd <= 0 || totalUsd > MAX_STORED_AMOUNT || discountUsd > MAX_STORED_AMOUNT || totalBs > MAX_STORED_AMOUNT ||
          lines.some((line) => line.subtotalUsd > MAX_STORED_AMOUNT || line.costUsd > MAX_STORED_AMOUNT)) {
        return { error: "El total de la venta supera el límite financiero permitido.", status: 400 as const };
      }
      const paymentRows = (parsed.data.payments ?? []).map((payment) => {
        const amountUsd = roundUsd(payment.currency === "USD" ? payment.amount : payment.amount / exchangeRate);
        const amountBs = roundUsd(payment.currency === "Bs" ? payment.amount : payment.amount * exchangeRate);
        return {
          amountUsd,
          amountBs,
          exchangeRate,
          currency: payment.currency,
          method: payment.method,
          note: payment.note?.trim() ?? "",
        };
      });
      if (paymentRows.some((payment) => payment.amountUsd > MAX_STORED_AMOUNT || payment.amountBs > MAX_STORED_AMOUNT)) {
        return { error: "El monto del pago supera el límite financiero permitido.", status: 400 as const };
      }
      const amountPaidUsd = roundUsd(paymentRows.reduce((sum, payment) => sum + payment.amountUsd, 0));
      if (amountPaidUsd > totalUsd) {
        return { error: "Los pagos no pueden superar el total de la venta.", status: 409 as const };
      }
      const balanceUsd = roundUsd(totalUsd - amountPaidUsd);
      if (balanceUsd > 0 && !customerId) {
        return { error: "Selecciona un cliente para dejar un saldo pendiente.", status: 400 as const };
      }

      for (const line of lines) {
        if (line.variant) {
          await tx.update(merchantInventoryVariantsTable)
            .set({ stock: line.variant.stock - line.quantity, updatedAt: new Date() })
            .where(and(
              eq(merchantInventoryVariantsTable.id, line.variant.id),
              eq(merchantInventoryVariantsTable.merchantId, scope.merchantId),
            ));
        } else {
          await tx.update(productsTable)
            .set({ stock: line.product.stock - line.quantity, updatedAt: new Date() })
            .where(and(
              eq(productsTable.id, line.product.id),
              eq(productsTable.merchantId, scope.merchantId),
            ));
        }
      }

      const saleNumber = `R44-${utcToday().replaceAll("-", "")}-${randomUUID().slice(0, 8).toUpperCase()}`;
      const [sale] = await tx.insert(merchantPosSalesTable).values({
        merchantId: scope.merchantId,
        saleNumber,
        customerId,
        customerName: customer?.name ?? parsed.data.customerName?.trim() ?? "Venta mostrador",
        customerPhone: customer?.phone ?? parsed.data.customerPhone?.trim() ?? "",
        notes: parsed.data.notes?.trim() ?? "",
        totalUsd,
        totalBs,
        discountUsd,
        exchangeRate,
        amountPaidUsd,
        idempotencyKey: parsed.data.idempotencyKey,
        status: balanceUsd <= 0 ? "paid" : amountPaidUsd > 0 ? "partial" : "unpaid",
        createdBy: scope.userId,
      }).returning();

      await tx.insert(merchantPosSaleItemsTable).values(lines.map((line) => ({
        saleId: sale.id,
        merchantId: scope.merchantId,
        productId: line.product.id,
        variantId: line.variant?.id ?? null,
        productName: line.productName,
        sku: line.sku,
        quantity: line.quantity,
        unitPriceUsd: line.unitPriceUsd,
        baseUnitPriceUsd: line.baseUnitPriceUsd,
        subtotalUsd: line.subtotalUsd,
        costUsd: line.costUsd,
        markupPercent: line.markupPercent,
      }))).returning();

      for (const payment of paymentRows) {
        const [insertedPayment] = await tx.insert(merchantPosPaymentsTable).values({
          merchantId: scope.merchantId,
          saleId: sale.id,
          ...payment,
          createdBy: scope.userId,
        }).returning();
        await tx.insert(merchantCashbookEntriesTable).values({
          merchantId: scope.merchantId,
          saleId: sale.id,
          posPaymentId: insertedPayment.id,
          entryType: "sale_payment",
          direction: "in",
          amountUsd: payment.amountUsd,
          amountBs: payment.amountBs,
          exchangeRate,
          currency: payment.currency,
          method: payment.method,
          note: payment.note || `Pago de ${saleNumber}`,
          createdBy: scope.userId,
        });
      }

      if (balanceUsd > 0 && customer) {
        const [account] = await tx.insert(merchantLedgerAccountsTable).values({
          merchantId: scope.merchantId,
          accountType: "receivable",
          customerId: customer.id,
          description: `Saldo de venta ${saleNumber}`,
          totalUsd: balanceUsd,
          paidUsd: 0,
          status: "open",
        }).returning();
        await tx.update(merchantPosSalesTable)
          .set({ ledgerAccountId: account.id })
          .where(and(
            eq(merchantPosSalesTable.id, sale.id),
            eq(merchantPosSalesTable.merchantId, scope.merchantId),
          ));
      }

      for (const line of lines) {
        const stockBefore = line.variant?.stock ?? line.product.stock;
        await tx.insert(merchantInventoryMovementsTable).values({
          merchantId: scope.merchantId,
          productId: line.product.id,
          variantId: line.variant?.id ?? null,
          movementType: "sale",
          quantityDelta: -line.quantity,
          stockBefore,
          stockAfter: stockBefore - line.quantity,
          reason: `Venta mostrador ${saleNumber}`,
          referenceId: sale.id,
          createdBy: scope.userId,
        });
      }

      return { saleId: sale.id, created: true };
    });
    if ("error" in result) {
      res.status(result.status ?? 400).json({ error: result.error });
      return;
    }
    if (!result.saleId) {
      res.status(500).json({ error: "No se pudo recuperar el identificador de la venta." });
      return;
    }
    invalidateProductsCache();
    const sale = await loadPosSale(result.saleId, scope);
    if (!sale) {
      res.status(500).json({ error: "La venta se guardó, pero no se pudo cargar su comprobante." });
      return;
    }
    res.status(result.created ? 201 : 200).json(CreateMerchantPosSaleResponse.parse(sale));
  } catch (error: any) {
    if (error?.statusCode === 400 || error?.statusCode === 409) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    next(error);
  }
});

router.get("/merchant/pos/sales/:saleId", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = GetMerchantPosSaleParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "El identificador de venta no es válido." });
    return;
  }
  try {
    const sale = await loadPosSale(params.data.saleId, scope);
    if (!sale) {
      res.status(404).json({ error: "Venta no encontrada." });
      return;
    }
    res.json(GetMerchantPosSaleResponse.parse(sale));
  } catch (error) {
    next(error);
  }
});

router.post("/merchant/pos/sales/:saleId/payments", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = AddMerchantPosSalePaymentParams.safeParse(req.params);
  const parsed = AddMerchantPosSalePaymentBody.strict().safeParse(req.body);
  if (!params.success || !parsed.success) {
    res.status(400).json({ error: "Revisa el monto, la moneda y el método del abono." });
    return;
  }
  if ((parsed.data.method === "cash_usd" && parsed.data.currency !== "USD") ||
      (parsed.data.method === "cash_bs" && parsed.data.currency !== "Bs")) {
    res.status(400).json({ error: "El método de pago no corresponde con la moneda seleccionada." });
    return;
  }
  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '4s'`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${scope.merchantId}:${parsed.data.idempotencyKey}`}, 0))`);
      const [previousPayment] = await tx.select({ saleId: merchantPosPaymentsTable.saleId })
        .from(merchantPosPaymentsTable)
        .where(and(
          eq(merchantPosPaymentsTable.merchantId, scope.merchantId),
          eq(merchantPosPaymentsTable.idempotencyKey, parsed.data.idempotencyKey),
        ))
        .limit(1);
      if (previousPayment) {
        if (previousPayment.saleId !== params.data.saleId) {
          return { error: "La clave de idempotencia ya se usó para otro cobro.", status: 409 as const };
        }
        return { saleId: previousPayment.saleId, created: false };
      }
      const [sale] = await tx.select().from(merchantPosSalesTable)
        .where(and(
          eq(merchantPosSalesTable.id, params.data.saleId),
          eq(merchantPosSalesTable.merchantId, scope.merchantId),
        ))
        .for("update")
        .limit(1);
      if (!sale) return { error: "Venta no encontrada.", status: 404 as const };
      if (sale.status === "void") return { error: "No se pueden cobrar ventas anuladas.", status: 409 as const };
      const [rateRow] = await tx.select({ value: exchangeRatesTable.value }).from(exchangeRatesTable)
        .where(eq(exchangeRatesTable.effectiveDate, utcToday()))
        .limit(1);
      if (!rateRow || Number(rateRow.value) <= 0) return { error: "No hay una tasa del día válida para este abono.", status: 503 as const };
      const exchangeRate = Number(rateRow.value);
      const amountUsd = roundUsd(parsed.data.currency === "USD" ? parsed.data.amount : parsed.data.amount / exchangeRate);
      const amountBs = roundUsd(parsed.data.currency === "Bs" ? parsed.data.amount : parsed.data.amount * exchangeRate);
      if (amountUsd > MAX_STORED_AMOUNT || amountBs > MAX_STORED_AMOUNT) {
        return { error: "El abono supera el límite financiero permitido.", status: 400 as const };
      }
      const balanceUsd = roundUsd(Number(sale.totalUsd) - Number(sale.amountPaidUsd));
      if (amountUsd <= 0 || amountUsd > balanceUsd) {
        return { error: "El abono debe ser positivo y no puede superar el saldo de la venta.", status: 409 as const };
      }
      const linkedAccount = sale.ledgerAccountId
        ? (await tx.select().from(merchantLedgerAccountsTable)
          .where(and(
            eq(merchantLedgerAccountsTable.id, sale.ledgerAccountId),
            eq(merchantLedgerAccountsTable.merchantId, scope.merchantId),
          ))
          .for("update")
          .limit(1))[0]
        : null;
      if (sale.ledgerAccountId && (!linkedAccount ||
          amountUsd > roundUsd(Number(linkedAccount.totalUsd) - Number(linkedAccount.paidUsd)))) {
        return { error: "El saldo de la cuenta vinculada no coincide con la venta.", status: 409 as const };
      }
      const nextPaidUsd = roundUsd(Number(sale.amountPaidUsd) + amountUsd);
      const nextStatus = nextPaidUsd >= Number(sale.totalUsd) ? "paid" : "partial";
      const [payment] = await tx.insert(merchantPosPaymentsTable).values({
        merchantId: scope.merchantId,
        saleId: sale.id,
        amountUsd,
        amountBs,
        exchangeRate,
        currency: parsed.data.currency,
        method: parsed.data.method,
        note: parsed.data.note?.trim() ?? "",
        idempotencyKey: parsed.data.idempotencyKey,
        createdBy: scope.userId,
      }).returning();
      await tx.update(merchantPosSalesTable)
        .set({ amountPaidUsd: nextPaidUsd, status: nextStatus, updatedAt: new Date() })
        .where(and(
          eq(merchantPosSalesTable.id, sale.id),
          eq(merchantPosSalesTable.merchantId, scope.merchantId),
        ));
      if (linkedAccount) {
        const nextAccountPaidUsd = roundUsd(Number(linkedAccount.paidUsd) + amountUsd);
        const [ledgerPayment] = await tx.insert(merchantLedgerPaymentsTable).values({
          merchantId: scope.merchantId,
          accountId: linkedAccount.id,
          amountUsd,
          amountBs,
          exchangeRate,
          method: parsed.data.method,
          note: parsed.data.note?.trim() ?? "",
          idempotencyKey: parsed.data.idempotencyKey,
          createdBy: scope.userId,
        }).returning();
        await tx.update(merchantLedgerAccountsTable)
          .set({
            paidUsd: nextAccountPaidUsd,
            status: nextAccountPaidUsd >= Number(linkedAccount.totalUsd) ? "paid" : "open",
            updatedAt: new Date(),
          })
          .where(and(
            eq(merchantLedgerAccountsTable.id, linkedAccount.id),
            eq(merchantLedgerAccountsTable.merchantId, scope.merchantId),
          ));
        await tx.insert(merchantCashbookEntriesTable).values({
          merchantId: scope.merchantId,
          saleId: sale.id,
          posPaymentId: payment.id,
          ledgerPaymentId: ledgerPayment.id,
          entryType: "ledger_payment",
          direction: "in",
          amountUsd,
          amountBs,
          exchangeRate,
          currency: parsed.data.currency,
          method: parsed.data.method,
          note: parsed.data.note?.trim() || `Abono de venta ${sale.saleNumber}`,
          createdBy: scope.userId,
        });
      } else {
        await tx.insert(merchantCashbookEntriesTable).values({
          merchantId: scope.merchantId,
          saleId: sale.id,
          posPaymentId: payment.id,
          entryType: "sale_payment",
          direction: "in",
          amountUsd,
          amountBs,
          exchangeRate,
          currency: parsed.data.currency,
          method: parsed.data.method,
          note: parsed.data.note?.trim() || `Abono de venta ${sale.saleNumber}`,
          createdBy: scope.userId,
        });
      }
      return { saleId: sale.id, created: true };
    });
    if ("error" in result) {
      res.status(result.status ?? 400).json({ error: result.error });
      return;
    }
    if (!result.saleId) {
      res.status(500).json({ error: "No se pudo recuperar el identificador de la venta." });
      return;
    }
    const sale = await loadPosSale(result.saleId, scope);
    if (!sale) {
      res.status(500).json({ error: "El pago se guardó, pero no se pudo cargar el comprobante." });
      return;
    }
    res.status(result.created ? 201 : 200).json(AddMerchantPosSalePaymentResponse.parse(sale));
  } catch (error) {
    next(error);
  }
});

export default router;
