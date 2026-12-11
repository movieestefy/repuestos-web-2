import { z } from "zod/v4";

const money = z.number().finite().min(0).max(99_999_999.99);

export const strictCreateProductInput = z.object({
  name: z.string().min(2).max(140),
  sku: z.string().min(1).max(60),
  category: z.string().min(2).max(60),
  description: z.string().max(1000),
  basePriceUsd: money,
  stock: z.number().int().min(0).max(1_000_000),
  imageUrl: z.string().max(300).nullable().optional(),
  galleryUrls: z.array(z.string().max(300)).max(6).optional(),
  isVisible: z.boolean(),
  condition: z.enum(["new", "used", "refurbished"]),
}).strict();

export const strictUpdateProductInput = strictCreateProductInput
  .omit({ sku: true })
  .partial()
  .strict();

export const strictProductVariantInput = z.object({
  name: z.string().min(1).max(100),
  sku: z.string().min(1).max(60),
  priceUsd: money,
  stock: z.number().int().min(0).max(1_000_000),
  imageUrl: z.string().max(300).nullable().optional(),
  galleryUrls: z.array(z.string().max(300)).max(6).optional(),
}).strict();

export const strictProductVariantUpdate = z.object({
  name: z.string().min(1).max(100).optional(),
  priceUsd: money.optional(),
  stock: z.number().int().min(0).max(1_000_000).optional(),
  imageUrl: z.string().max(300).nullable().optional(),
  galleryUrls: z.array(z.string().max(300)).max(6).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Debe indicar al menos un cambio.");

export const strictPricingRuleInput = z.object({
  scope: z.enum(["global", "category", "match", "product"]),
  category: z.string().trim().min(2).max(60).optional(),
  matchText: z.string().trim().min(2).max(100).optional(),
  productId: z.string().uuid().optional(),
  percentage: z.number().finite().min(0).max(100),
}).strict().superRefine((value, context) => {
  const targetFields = {
    category: value.category,
    matchText: value.matchText,
    productId: value.productId,
  };
  const requiredField = {
    global: undefined,
    category: "category",
    match: "matchText",
    product: "productId",
  }[value.scope];

  for (const [field, fieldValue] of Object.entries(targetFields)) {
    if (field === requiredField ? fieldValue === undefined : fieldValue !== undefined) {
      context.addIssue({
        code: "custom",
        path: [field],
        message: field === requiredField ? "Este filtro es obligatorio para la regla." : "Este filtro no corresponde al alcance seleccionado.",
      });
    }
  }
});

export const strictCreateOrderInput = z.object({
  items: z.array(z.object({
    productId: z.string().uuid(),
    quantity: z.number().int().min(1).max(20),
    variantId: z.string().uuid().nullable().optional(),
  }).strict()).min(1).max(50),
  customerName: z.string().min(2).max(120),
  customerPhone: z.string().min(7).max(30),
  deliveryCity: z.string().min(2).max(80),
  pickupNotes: z.string().max(500).optional(),
}).strict();

export const strictPartRequestUpdateInput = z.object({
  status: z.enum(["pending", "contacted", "resolved"]),
  merchantId: z.string().uuid().optional(),
  saleAmountUsd: money.optional(),
}).strict();
