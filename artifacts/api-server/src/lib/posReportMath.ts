export interface CounterProductSaleRow {
  saleId: string;
  saleTotalUsd: number;
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  grossUsd: number;
  costUsd: number;
}

export interface CounterProductSummary {
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  counterSalesUsd: number;
  costUsd: number;
}

const roundUsd = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function allocateCounterProductSales(rows: CounterProductSaleRow[]): CounterProductSummary[] {
  const bySale = new Map<string, CounterProductSaleRow[]>();
  for (const row of rows) {
    const saleRows = bySale.get(row.saleId) ?? [];
    saleRows.push(row);
    bySale.set(row.saleId, saleRows);
  }

  const products = new Map<string, CounterProductSummary>();
  for (const saleRows of bySale.values()) {
    saleRows.sort((a, b) => a.productId.localeCompare(b.productId));
    const grossUsd = saleRows.reduce((sum, row) => sum + row.grossUsd, 0);
    let allocatedUsd = 0;
    saleRows.forEach((row, index) => {
      const netSalesUsd = index === saleRows.length - 1
        ? roundUsd(row.saleTotalUsd - allocatedUsd)
        : grossUsd > 0 ? roundUsd(row.grossUsd * row.saleTotalUsd / grossUsd) : 0;
      allocatedUsd = roundUsd(allocatedUsd + netSalesUsd);
      const product = products.get(row.productId) ?? {
        productId: row.productId,
        productName: row.productName,
        sku: row.sku,
        quantity: 0,
        counterSalesUsd: 0,
        costUsd: 0,
      };
      product.quantity += row.quantity;
      product.counterSalesUsd = roundUsd(product.counterSalesUsd + netSalesUsd);
      product.costUsd = roundUsd(product.costUsd + row.costUsd);
      products.set(row.productId, product);
    });
  }
  return [...products.values()];
}
