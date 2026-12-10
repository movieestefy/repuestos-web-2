import * as xlsx from "xlsx";
import path from "node:path";

const MAX_PRODUCT_IMPORT_BYTES = 7 * 1024 * 1024;
const MAX_PRODUCT_IMPORT_ROWS = 1000;
const ALLOWED_IMPORT_MIME_TYPES = new Set([
  "text/csv",
  "text/plain",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/octet-stream",
]);

export class ProductImportFileError extends Error {}

export function decodeProductImportData(fileData: string, fileName: string): Buffer {
  const trimmedName = fileName.trim();
  const safeBaseName = path.basename(trimmedName);
  const extension = path.extname(safeBaseName).toLowerCase();
  if (
    !trimmedName ||
    trimmedName !== safeBaseName ||
    trimmedName.length > 120 ||
    ![".csv", ".xlsx", ".xls"].includes(extension)
  ) {
    throw new ProductImportFileError("Usa un archivo CSV, XLSX o XLS con nombre válido.");
  }

  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(fileData);
  if (!match || !ALLOWED_IMPORT_MIME_TYPES.has(match[1].toLowerCase())) {
    throw new ProductImportFileError("El archivo no tiene un formato de carga válido.");
  }
  const encoded = match[2];
  if (encoded.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new ProductImportFileError("El contenido del archivo está dañado.");
  }

  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const decodedLength = (encoded.length / 4) * 3 - padding;
  if (decodedLength < 1 || decodedLength > MAX_PRODUCT_IMPORT_BYTES) {
    throw new ProductImportFileError("El archivo debe pesar entre 1 byte y 7 MB.");
  }

  const buffer = Buffer.from(encoded, "base64");
  if (buffer.length !== decodedLength) {
    throw new ProductImportFileError("El contenido del archivo está dañado.");
  }

  if (extension === ".csv") {
    if (buffer.includes(0)) {
      throw new ProductImportFileError("El archivo CSV contiene datos binarios.");
    }
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      throw new ProductImportFileError("El archivo CSV debe estar codificado en UTF-8.");
    }
  } else if (extension === ".xlsx" && buffer.subarray(0, 4).toString("hex") !== "504b0304") {
    throw new ProductImportFileError("El contenido no corresponde a un archivo XLSX.");
  } else if (
    extension === ".xls" &&
    buffer.subarray(0, 8).toString("hex") !== "d0cf11e0a1b11ae1"
  ) {
    throw new ProductImportFileError("El contenido no corresponde a un archivo XLS.");
  }

  return buffer;
}

export interface ParsedProductRow {
  sku: string;
  name: string;
  category: string;
  brand?: string;
  compatibleModels?: string;
  location?: string;
  description: string;
  priceUsd: number;
  stock: number;
  condition: "new" | "used" | "refurbished";
  isVisible: boolean;
}

/**
 * Parses an Excel (.xlsx, .xls) or CSV buffer and extracts valid product records.
 */
export function parseProductFile(buffer: Buffer): { rows: ParsedProductRow[]; errors: string[] } {
  const workbook = xlsx.read(buffer, { type: "buffer", raw: false, sheetRows: MAX_PRODUCT_IMPORT_ROWS + 1 });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error("El archivo no contiene hojas válidas.");
  }

  const sheet = workbook.Sheets[sheetName];
  const rawRows: Record<string, any>[] = xlsx.utils.sheet_to_json(sheet, { defval: "" });

  if (!rawRows || rawRows.length === 0) {
    throw new Error("El archivo está vacío o no contiene filas con datos.");
  }
  if (rawRows.length > MAX_PRODUCT_IMPORT_ROWS) {
    throw new ProductImportFileError(`El archivo supera el límite de ${MAX_PRODUCT_IMPORT_ROWS} filas.`);
  }

  const rows: ParsedProductRow[] = [];
  const errors: string[] = [];

  for (let i = 0; i < rawRows.length; i++) {
    const raw = rawRows[i];
    const rowNum = i + 2; // header is row 1

    // Extract fields matching various header variations (Spanish/English)
    const name = String(
      raw["Nombre"] || raw["nombre"] || raw["Name"] || raw["Producto"] || raw["producto"] || ""
    ).trim();

    if (!name || name.length > 140) {
      errors.push(`Fila ${rowNum}: El nombre falta o supera 140 caracteres.`);
      continue;
    }

    let sku = String(
      raw["SKU"] || raw["sku"] || raw["Código"] || raw["Codigo"] || raw["codigo"] || ""
    ).trim();

    if (!sku) {
      // Auto-generate SKU from name
      sku = `SKU-${name.slice(0, 3).toUpperCase()}-${Date.now().toString().slice(-4)}-${i + 1}`;
    }
    if (sku.length > 60) {
      errors.push(`Fila ${rowNum} (${name}): El SKU supera 60 caracteres.`);
      continue;
    }

    const category = String(
      raw["Categoría"] || raw["Categoria"] || raw["categoria"] || raw["Category"] || "Repuestos"
    ).trim();
    if (category.length > 60) {
      errors.push(`Fila ${rowNum} (${name}): La categoría supera 60 caracteres.`);
      continue;
    }

    const brand = String(raw["Marca"] || raw["marca"] || raw["Brand"] || "").trim();
    const app = String(
      raw["Aplica para (Motos)"] ||
      raw["Aplica para"] ||
      raw["Modelos"] ||
      raw["Aplicación"] ||
      raw["Aplicacion"] ||
      raw["Modelo"] ||
      raw["Moto"] ||
      ""
    ).trim();
    const location = String(
      raw["Ubicación (Pasillo/Estante)"] ||
      raw["Ubicación"] ||
      raw["Ubicacion"] ||
      raw["Pasillo"] ||
      raw["Estante"] ||
      raw["Location"] ||
      ""
    ).trim();
    let desc = String(
      raw["Descripción Breve"] ||
      raw["Descripción"] ||
      raw["Descripcion"] ||
      raw["Description"] ||
      ""
    ).trim();

    // Enrich description with Brand, Application, and Location if provided
    const extras: string[] = [];
    if (brand) extras.push(`Marca: ${brand}`);
    if (app) extras.push(`Aplicación: ${app}`);
    if (location) extras.push(`Ubicación: ${location}`);
    if (extras.length > 0) {
      desc = desc ? `${desc} (${extras.join(" | ")})` : extras.join(" | ");
    }

    // Price USD
    const rawPrice =
      raw["Precio (USD)"] ??
      raw["Precio USD"] ??
      raw["Precio"] ??
      raw["precio"] ??
      raw["priceUsd"] ??
      raw["USD"] ??
      raw["Precio ($)"];
    const rawPriceString = String(rawPrice).trim().replace(/[$\s]/g, "");
    const cleanedPriceStr =
      rawPriceString.includes(",") && !rawPriceString.includes(".")
        ? rawPriceString.replace(",", ".")
        : rawPriceString.replace(/,/g, "");
    const priceUsd = Number(cleanedPriceStr);

    if (!Number.isFinite(priceUsd) || priceUsd <= 0 || priceUsd > 999_999_999.99) {
      errors.push(`Fila ${rowNum} (${name}): Precio USD inválido. Debe ser mayor a 0 y estar dentro del límite.`);
      continue;
    }

    // Stock Inicial
    const rawStock =
      raw["Stock Inicial"] ??
      raw["Stock"] ??
      raw["stock"] ??
      raw["Cantidad"] ??
      raw["cantidad"] ??
      0;
    const stock = rawStock === "" ? 0 : Number(rawStock);
    if (!Number.isInteger(stock) || stock < 0 || stock > 1_000_000) {
      errors.push(`Fila ${rowNum} (${name}): Stock inválido. Usa un entero entre 0 y 1.000.000.`);
      continue;
    }

    // Condition
    const rawCond = String(raw["Condición"] || raw["Condicion"] || raw["condition"] || "new")
      .trim()
      .toLowerCase();
    let condition: "new" | "used" | "refurbished" = "new";
    if (rawCond.includes("usad") || rawCond === "used") {
      condition = "used";
    } else if (rawCond.includes("reacon") || rawCond === "refurbished") {
      condition = "refurbished";
    }

    rows.push({
      sku,
      name,
      category: category || "Repuestos",
      brand: brand || undefined,
      compatibleModels: app || undefined,
      location: location || undefined,
      description: desc || name,
      priceUsd: Math.round(priceUsd * 100) / 100,
      stock,
      condition,
      isVisible: true,
    });
  }

  return { rows, errors };
}
