const path = require("path");
const dotenv = require("dotenv");

const projectRoot = path.join(__dirname, "..");
dotenv.config({ path: path.join(projectRoot, ".env") });

function parseList(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseJsonObject(value, fallback) {
  if (!value) {
    return fallback;
  }

  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
  } catch (_error) {
    return fallback;
  }
}

const dataDir = path.join(projectRoot, "data");

const defaultOdooFieldMap = {
  name: "$name",
  x_external_key: "$externalKey",
  x_coupon_code: "couponCode",
  x_invoice_id: "invoiceId",
  x_invoice_number: "invoiceNumber",
  x_order_id: "orderId",
  x_client_id: "clientId",
  x_client_name: "clientName",
  x_client_email: "clientEmail",
  x_payment_method: "paymentMethod",
  x_invoice_date: "invoiceDate",
  x_invoice_date_paid: "invoiceDatePaid",
  x_currency_prefix: "currencyPrefix",
  x_currency_suffix: "currencySuffix",
  x_hosting_amount: "hostingAmount",
  x_coupon_discount_amount: "couponDiscountAmount",
  x_hosting_tax_amount: "hostingTaxAmount",
  x_gross_receivable_amount: "grossReceivableAmount",
  x_receivable_amount_before_refund: "receivableAmountBeforeRefund",
  x_refund_amount: "refundAmount",
  x_allocated_refund_amount: "allocatedRefundAmount",
  x_receivable_amount: "receivableAmount",
  x_stripe_fee: "stripeFee",
  x_commission_rate: "commissionRate",
  x_commission_amount: "commissionAmount",
  x_hosting_product_names: "$hostingProductNamesCsv",
  x_hosting_descriptions: "$hostingDescriptions",
  x_source_payload_json: "$rawJson",
};

module.exports = {
  port: Number(process.env.PORT || 3000),
  dataDir,
  projectRoot,
  whmcs: {
    apiUrl: process.env.WHMCS_API_URL || "",
    identifier: process.env.WHMCS_API_IDENTIFIER || "",
    secret: process.env.WHMCS_API_SECRET || "",
    pollIntervalMs: Number(process.env.WHMCS_POLL_INTERVAL_MS || 60000),
    lookbackInvoices: Number(process.env.WHMCS_LOOKBACK_INVOICES || 100),
  },
  odoo: {
    mode: process.env.ODOO_SYNC_MODE || "jsonrpc_model",
    url: process.env.ODOO_URL || "",
    db: process.env.ODOO_DB || "",
    username: process.env.ODOO_USERNAME || "",
    password: process.env.ODOO_PASSWORD || "",
    model: process.env.ODOO_MODEL || "x_coupon_commission",
    uniqueField: process.env.ODOO_UNIQUE_FIELD || "x_external_key",
    autoSync: String(process.env.ODOO_AUTO_SYNC || "").toLowerCase() === "true",
    timeoutMs: Number(process.env.ODOO_TIMEOUT_MS || 20000),
    fieldMap: parseJsonObject(process.env.ODOO_FIELD_MAP_JSON, defaultOdooFieldMap),
    httpEndpoint: process.env.ODOO_HTTP_ENDPOINT || "/api/coupon-sales",
    httpMethod: process.env.ODOO_HTTP_METHOD || "POST",
    httpHeaders: parseJsonObject(process.env.ODOO_HTTP_HEADERS_JSON, {}),
  },
  commissionRate: Number(process.env.COMMISSION_RATE || 0.4),
  lowCommissionProductNames: parseList(process.env.LOW_COMMISSION_PRODUCT_NAMES || ""),
  lowCommissionRate: Number(process.env.LOW_COMMISSION_RATE || 0.2),
  hostingGroupNames: parseList(process.env.HOSTING_GROUP_NAMES || "Web Hosting,VPS Hosting"),
  hostingProductNames: parseList(process.env.HOSTING_PRODUCT_NAMES || ""),
  hostingKeywords: parseList(process.env.HOSTING_KEYWORDS || "hosting,shared hosting,vps,server/vps"),
  campaignStartDate: process.env.CAMPAIGN_START_DATE || "",
  campaignDurationDays: Number(process.env.CAMPAIGN_DURATION_DAYS || 40),
};
