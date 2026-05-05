const path = require("path");
const { JsonStore } = require("./storage");

function buildExternalKey(sale) {
  return [sale.invoiceId || "", sale.couponCode || ""].join(":");
}

function getPathValue(source, dottedPath) {
  return dottedPath.split(".").reduce((value, segment) => value?.[segment], source);
}

function normalizeMappedValue(value) {
  if (value === undefined) {
    return undefined;
  }

  if (value === null) {
    return false;
  }

  if (Array.isArray(value)) {
    if (value.every((item) => ["string", "number", "boolean"].includes(typeof item))) {
      return value.join(", ");
    }

    return JSON.stringify(value);
  }

  if (typeof value === "object") {
    return JSON.stringify(value);
  }

  return value;
}

function resolveFieldMapping(sale, mapping, externalKey) {
  switch (mapping) {
    case "$externalKey":
      return externalKey;
    case "$name":
      return `Coupon ${sale.couponCode || "-"} / Invoice ${sale.invoiceNumber || sale.invoiceId || "-"}`;
    case "$hostingDescriptions":
      return (sale.hostingItems || []).map((item) => item.description).join(" | ");
    case "$hostingProductNamesCsv":
      return (sale.hostingProductNames || []).join(", ");
    case "$rawJson":
      return JSON.stringify(sale);
    default:
      if (typeof mapping === "string" && mapping.startsWith("literal:")) {
        return mapping.slice("literal:".length);
      }

      return getPathValue(sale, mapping);
  }
}

function buildOdooSalePayload(sale, fieldMap) {
  const externalKey = buildExternalKey(sale);
  const payload = {};

  for (const [fieldName, mapping] of Object.entries(fieldMap || {})) {
    const resolvedValue = resolveFieldMapping(sale, mapping, externalKey);
    const normalizedValue = normalizeMappedValue(resolvedValue);
    if (normalizedValue !== undefined) {
      payload[fieldName] = normalizedValue;
    }
  }

  return payload;
}

function toIsoDate(dateValue) {
  const source = String(dateValue || "");
  if (!source) {
    return "";
  }

  return source.includes(" ") ? source.slice(0, 10) : source;
}

function getProductRef(item, fallbackIndex) {
  const description = String(item.description || "").trim();
  if (description) {
    return description.split(" - ")[0].trim();
  }

  return item.type || `Product ${fallbackIndex + 1}`;
}

function shouldIncludeApiProduct(item) {
  const itemType = String(item.type || "").toLowerCase();
  return itemType !== "promohosting" && Number(item.amount || 0) > 0;
}

function buildApiProducts(sale) {
  return (sale.allInvoiceItems || [])
    .filter(shouldIncludeApiProduct)
    .map((item, index) => ({
      product_ref: getProductRef(item, index),
      quantity: 1,
      product_amount: Number(item.amount || 0),
    }));
}

function buildOdooApiPayload(sale) {
  const externalKey = buildExternalKey(sale);

  return {
    customer_name: sale.clientName || "",
    coupon_code: sale.couponCode || "",
    incoming_date: toIsoDate(sale.invoiceDatePaid || sale.invoiceDate),
    description: (sale.hostingItems || []).map((item) => item.description).join(" | "),
    invoice_number: sale.invoiceNumber || sale.invoiceId || "",
    product: buildApiProducts(sale),
    stripe_fee: Number(sale.stripeFee || 0),
    total_amount: Number(sale.invoiceTotalAmount ?? sale.grossReceivableAmount ?? sale.receivableAmount ?? 0),
    campaign_order_id: sale.orderId || "",
    invoice_id: sale.invoiceId || "",
    client_email: sale.clientEmail || "",
    payment_method: sale.paymentMethod || "",
    refund_amount: Number(sale.allocatedRefundAmount || 0),
    commission_amount: Number(sale.commissionAmount || 0),
    external_key: externalKey,
    source_payload: sale,
  };
}

class OdooClient {
  constructor(config) {
    this.config = config;
    this.uid = null;
  }

  isConfigured() {
    if (this.config.mode === "http_json") {
      return Boolean(this.config.url && this.config.httpEndpoint);
    }

    return Boolean(
      this.config.url &&
        this.config.db &&
        this.config.username &&
        this.config.password &&
        this.config.model
    );
  }

  async callJsonRpc(service, method, args) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs || 20000);

    try {
      const response = await fetch(`${this.config.url.replace(/\/$/, "")}/jsonrpc`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "call",
          params: {
            service,
            method,
            args,
          },
          id: Date.now(),
        }),
        signal: controller.signal,
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload?.error?.message || `Odoo request failed with ${response.status}.`);
      }

      if (payload.error) {
        const message =
          payload.error.data?.message || payload.error.message || "Unknown Odoo JSON-RPC error.";
        throw new Error(message);
      }

      return payload.result;
    } finally {
      clearTimeout(timeout);
    }
  }

  async authenticate() {
    if (this.uid !== null) {
      return this.uid;
    }

    this.uid = await this.callJsonRpc("common", "login", [
      this.config.db,
      this.config.username,
      this.config.password,
    ]);

    return this.uid;
  }

  async executeKw(model, method, positionalArgs = [], keywordArgs = {}) {
    const uid = await this.authenticate();
    return this.callJsonRpc("object", "execute_kw", [
      this.config.db,
      uid,
      this.config.password,
      model,
      method,
      positionalArgs,
      keywordArgs,
    ]);
  }

  async searchRead(model, domain, fields = ["id"], limit = 1) {
    return this.executeKw(model, "search_read", [domain], { fields, limit });
  }

  async createRecord(model, values) {
    return this.executeKw(model, "create", [values]);
  }

  async updateRecord(model, recordId, values) {
    return this.executeKw(model, "write", [[recordId], values]);
  }

  async upsertByUniqueField(model, uniqueField, uniqueValue, values) {
    const matches = await this.searchRead(model, [[uniqueField, "=", uniqueValue]], ["id"], 1);
    if (matches.length > 0) {
      await this.updateRecord(model, matches[0].id, values);
      return { id: matches[0].id, operation: "update" };
    }

    const id = await this.createRecord(model, values);
    return { id, operation: "create" };
  }

  async postJsonPayload(payload) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs || 20000);

    try {
      const response = await fetch(`${this.config.url.replace(/\/$/, "")}${this.config.httpEndpoint}`, {
        method: this.config.httpMethod || "POST",
        headers: {
          "Content-Type": "application/json",
          ...this.config.httpHeaders,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const text = await response.text();
      let data = null;

      try {
        data = text ? JSON.parse(text) : null;
      } catch (_error) {
        data = text;
      }

      if (!response.ok) {
        throw new Error(
          typeof data === "string"
            ? data
            : data?.message || data?.error || `Odoo HTTP sync failed with ${response.status}.`
        );
      }

      return data;
    } finally {
      clearTimeout(timeout);
    }
  }
}

class OdooSyncService {
  constructor({ config, odoo }) {
    this.config = config;
    this.odoo = odoo;
    this.stateStore = new JsonStore(path.join(config.dataDir, "odoo-sync.json"), {
      lastRunAt: null,
      lastSuccessAt: null,
      lastError: null,
      lastResult: null,
      records: {},
    });
    this.isRunning = false;
  }

  getState() {
    return {
      ...this.stateStore.data,
      isRunning: this.isRunning,
    };
  }

  async syncSales(sales) {
    if (!this.odoo.isConfigured()) {
      return {
        skipped: true,
        reason: "Odoo credentials or model are not configured.",
        totalSales: sales.length,
      };
    }

    if (this.isRunning) {
      return { skipped: true, reason: "Odoo sync already running." };
    }

    this.isRunning = true;
    this.stateStore.data.lastRunAt = new Date().toISOString();
    this.stateStore.data.lastError = null;
    this.stateStore.save();

    let successCount = 0;
    let createCount = 0;
    let updateCount = 0;
    let failedCount = 0;

    try {
      for (const sale of sales) {
        const externalKey = buildExternalKey(sale);

        try {
          let result;

          if (this.config.odoo.mode === "http_json") {
            const payload = buildOdooApiPayload(sale);
            const response = await this.odoo.postJsonPayload(payload);
            result = {
              id: response?.id || externalKey,
              operation: "push",
              response,
            };
            successCount += 1;
          } else {
            const values = buildOdooSalePayload(sale, this.config.odoo.fieldMap);
            result = await this.odoo.upsertByUniqueField(
              this.config.odoo.model,
              this.config.odoo.uniqueField,
              externalKey,
              values
            );
            successCount += 1;
            if (result.operation === "create") {
              createCount += 1;
            } else {
              updateCount += 1;
            }
          }

          this.stateStore.data.records[externalKey] = {
            invoiceId: sale.invoiceId || "",
            couponCode: sale.couponCode || "",
            odooRecordId: result.id,
            lastOperation: result.operation,
            lastSyncedAt: new Date().toISOString(),
            lastError: null,
          };
        } catch (error) {
          failedCount += 1;
          this.stateStore.data.records[externalKey] = {
            invoiceId: sale.invoiceId || "",
            couponCode: sale.couponCode || "",
            odooRecordId: this.stateStore.data.records[externalKey]?.odooRecordId || null,
            lastOperation: this.stateStore.data.records[externalKey]?.lastOperation || null,
            lastSyncedAt: this.stateStore.data.records[externalKey]?.lastSyncedAt || null,
            lastError: error.message,
          };
        }
      }

      const result = {
        skipped: false,
        totalSales: sales.length,
        successCount,
        createCount,
        updateCount,
        failedCount,
        mode: this.config.odoo.mode,
      };

      this.stateStore.data.lastSuccessAt = new Date().toISOString();
      this.stateStore.data.lastResult = result;
      this.stateStore.data.lastError = failedCount > 0 ? `${failedCount} Odoo rows failed.` : null;
      this.stateStore.save();

      return result;
    } catch (error) {
      this.stateStore.data.lastError = error.message;
      this.stateStore.save();
      throw error;
    } finally {
      this.isRunning = false;
    }
  }
}

module.exports = {
  OdooClient,
  OdooSyncService,
  buildExternalKey,
  buildOdooApiPayload,
  buildOdooSalePayload,
};
