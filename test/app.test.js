const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { computeCommission, roundMoney, toNumber } = require("../src/commission");
const {
  buildExternalKey,
  buildOdooApiPayload,
  buildOdooSalePayload,
  OdooSyncService,
} = require("../src/odoo");
const { normalizeArray } = require("../src/whmcs");
const { SyncService } = require("../src/sync");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zenexcampain-"));
}

test("commission helpers parse and round money safely", () => {
  assert.equal(toNumber("210.00"), 210);
  assert.equal(roundMoney(10.105), 10.11);
  assert.equal(computeCommission(210, 0.4), 84);
});

test("normalizeArray handles array, object, and empty values", () => {
  assert.deepEqual(normalizeArray({ invoice: [{ id: 1 }] }, "invoice"), [{ id: 1 }]);
  assert.deepEqual(normalizeArray({ invoice: { id: 2 } }, "invoice"), [{ id: 2 }]);
  assert.deepEqual(normalizeArray(null, "invoice"), []);
});

test("campaign window accepts dates from start day through next 40 days", () => {
  const service = new SyncService({
    config: {
      dataDir: makeTempDir(),
      commissionRate: 0.4,
      lowCommissionProductNames: [],
      lowCommissionRate: 0.2,
      hostingGroupNames: ["Web Hosting"],
      hostingProductNames: [],
      hostingKeywords: [],
      campaignStartDate: "2026-04-29",
      campaignDurationDays: 40,
    },
    whmcs: {},
  });

  assert.equal(service.isInsideCampaignWindow("2026-04-29 00:00:00"), true);
  assert.equal(service.isInsideCampaignWindow("2026-06-08 23:59:59"), true);
  assert.equal(service.isInsideCampaignWindow("2026-04-28 23:59:59"), false);
  assert.equal(service.isInsideCampaignWindow("2026-06-09 00:00:00"), false);
});

test("commission formula uses hosting minus coupon plus tax minus stripe fee", () => {
  const hostingAmount = 48;
  const couponDiscountAmount = 7.2;
  const taxRate = 3;
  const stripeFee = 0;

  const hostingNetAmount = roundMoney(hostingAmount - couponDiscountAmount);
  const hostingTaxAmount = roundMoney(hostingNetAmount * (taxRate / 100));
  const receivableAmount = roundMoney(hostingNetAmount + hostingTaxAmount - stripeFee);
  const commissionAmount = computeCommission(receivableAmount, 0.4);

  assert.equal(receivableAmount, 42.02);
  assert.equal(commissionAmount, 16.81);
});

test("ZenBasic uses low commission rate while other products use default rate", () => {
  const service = new SyncService({
    config: {
      dataDir: makeTempDir(),
      commissionRate: 0.4,
      lowCommissionProductNames: ["ZenBasic"],
      lowCommissionRate: 0.2,
      hostingGroupNames: ["Web Hosting"],
      hostingProductNames: [],
      hostingKeywords: [],
      campaignStartDate: "2026-04-29",
      campaignDurationDays: 40,
    },
    whmcs: {},
  });

  assert.equal(service.getCommissionRateForProducts(["ZenBasic"]), 0.2);
  assert.equal(service.getCommissionRateForProducts(["ZenPopular1"]), 0.4);
});

test("refunds reduce commission automatically for coupon sales", async () => {
  const service = new SyncService({
    config: {
      dataDir: makeTempDir(),
      commissionRate: 0.4,
      lowCommissionProductNames: [],
      lowCommissionRate: 0.2,
      hostingGroupNames: ["Web Hosting"],
      hostingProductNames: [],
      hostingKeywords: [],
      campaignStartDate: "2026-04-29",
      campaignDurationDays: 40,
    },
    whmcs: {
      async getClientProduct() {
        return { groupname: "Web Hosting", name: "ZenPopular1" };
      },
      async getTransactions() {
        return [
          {
            gateway: "stripe",
            amountin: "100.00",
            amountout: "50.00",
            fees: "3.00",
            transid: "txn_123",
          },
        ];
      },
    },
  });

  const record = await service.createSaleRecord(
    {
      invoiceid: "1",
      invoicenum: "INV-1",
      userid: "10",
      date: "2026-04-29",
      datepaid: "2026-04-29 11:03:06",
      taxrate: "0",
      total: "100.00",
      paymentmethod: "stripe",
      items: {
        item: [
          {
            type: "Hosting",
            relid: "689",
            description: "ZenPopular1 - sherazdevtest.com",
            amount: "100.00",
          },
          {
            type: "PromoHosting",
            relid: "689",
            description: "Promotional Code: 4010",
            amount: "0.00",
          },
        ],
      },
    },
    {
      firstname: "Sheraz",
      lastname: "H.",
      email: "test@example.com",
    },
    new Map([["1", { id: "714", invoiceid: "1", promocode: "4010" }]])
  );

  assert.equal(record.refundAmount, 50);
  assert.equal(record.allocatedRefundAmount, 50);
  assert.equal(record.receivableAmountBeforeRefund, 97);
  assert.equal(record.receivableAmount, 47);
  assert.equal(record.commissionAmount, 18.8);
});

test("full refunds floor commission at zero instead of going negative", async () => {
  const service = new SyncService({
    config: {
      dataDir: makeTempDir(),
      commissionRate: 0.4,
      lowCommissionProductNames: [],
      lowCommissionRate: 0.2,
      hostingGroupNames: ["Web Hosting"],
      hostingProductNames: [],
      hostingKeywords: [],
      campaignStartDate: "2026-04-29",
      campaignDurationDays: 40,
    },
    whmcs: {
      async getClientProduct() {
        return { groupname: "Web Hosting", name: "ZenPopular1" };
      },
      async getTransactions() {
        return [
          {
            gateway: "stripe",
            amountin: "100.00",
            amountout: "100.00",
            fees: "3.00",
            transid: "txn_123",
          },
        ];
      },
    },
  });

  const record = await service.createSaleRecord(
    {
      invoiceid: "1",
      invoicenum: "INV-1",
      userid: "10",
      date: "2026-04-29",
      datepaid: "2026-04-29 11:03:06",
      taxrate: "0",
      total: "100.00",
      paymentmethod: "stripe",
      items: {
        item: [
          {
            type: "Hosting",
            relid: "689",
            description: "ZenPopular1 - sherazdevtest.com",
            amount: "100.00",
          },
        ],
      },
    },
    {
      firstname: "Sheraz",
      lastname: "H.",
      email: "test@example.com",
    },
    new Map([["1", { id: "714", invoiceid: "1", promocode: "4010" }]])
  );

  assert.equal(record.allocatedRefundAmount, 100);
  assert.equal(record.receivableAmount, 0);
  assert.equal(record.commissionAmount, 0);
});

test("buildExternalKey uses invoice and coupon code", () => {
  assert.equal(buildExternalKey({ invoiceId: "910", couponCode: "4010" }), "910:4010");
});

test("buildOdooSalePayload maps full sale data for Odoo", () => {
  const sale = {
    invoiceId: "910",
    invoiceNumber: "659",
    orderId: "714",
    clientId: "248",
    clientName: "Sheraz H.",
    clientEmail: "client@example.com",
    couponCode: "4010",
    paymentMethod: "stripe",
    invoiceDate: "2026-04-29",
    invoiceDatePaid: "2026-04-29 11:03:06",
    currencyPrefix: "$",
    currencySuffix: "USD",
    hostingAmount: 108,
    couponDiscountAmount: 16.2,
    hostingTaxAmount: 2.75,
    grossReceivableAmount: 94.55,
    receivableAmountBeforeRefund: 94.55,
    refundAmount: 10,
    allocatedRefundAmount: 10,
    receivableAmount: 84.55,
    stripeFee: 0,
    commissionRate: 0.4,
    commissionAmount: 33.82,
    hostingProductNames: ["ZenPopular1"],
    hostingItems: [{ description: "ZenPopular1 - sherazdevtest.com" }],
  };

  const payload = buildOdooSalePayload(sale, {
    name: "$name",
    x_external_key: "$externalKey",
    x_coupon_code: "couponCode",
    x_commission_amount: "commissionAmount",
    x_hosting_product_names: "$hostingProductNamesCsv",
    x_hosting_descriptions: "$hostingDescriptions",
    x_source_payload_json: "$rawJson",
  });

  assert.equal(payload.name, "Coupon 4010 / Invoice 659");
  assert.equal(payload.x_external_key, "910:4010");
  assert.equal(payload.x_coupon_code, "4010");
  assert.equal(payload.x_commission_amount, 33.82);
  assert.equal(payload.x_hosting_product_names, "ZenPopular1");
  assert.equal(payload.x_hosting_descriptions, "ZenPopular1 - sherazdevtest.com");
  assert.match(payload.x_source_payload_json, /"couponCode":"4010"/);
});

test("buildOdooApiPayload matches nested example shape", () => {
  const payload = buildOdooApiPayload({
    invoiceId: "910",
    invoiceNumber: "213436756723323",
    invoiceDatePaid: "2026-05-03 14:33:12",
    invoiceTotalAmount: 209.08,
    orderId: "38473e2",
    clientName: "Rayta Islam",
    clientEmail: "rayta@example.com",
    couponCode: "1391",
    paymentMethod: "stripe",
    stripeFee: 9.5,
    allocatedRefundAmount: 0,
    commissionAmount: 79.2,
    hostingItems: [{ description: "Mixed commission test" }],
    allInvoiceItems: [
      { type: "Hosting", description: "ZenFlexible - example.com", amount: 197.76 },
      { type: "PromoHosting", description: "Promotional Code: 1391 - 15%", amount: -20 },
      { type: "Domain", description: "Domain - example.com", amount: 11.3197 },
    ],
  });

  assert.deepEqual(payload, {
    customer_name: "Rayta Islam",
    coupon_code: "1391",
    incoming_date: "2026-05-03",
    description: "Mixed commission test",
    invoice_number: "213436756723323",
    product: [
      {
        product_ref: "ZenFlexible",
        quantity: 1,
        product_amount: 197.76,
      },
      {
        product_ref: "Domain",
        quantity: 1,
        product_amount: 11.3197,
      },
    ],
    stripe_fee: 9.5,
    total_amount: 209.08,
    campaign_order_id: "38473e2",
    invoice_id: "910",
    client_email: "rayta@example.com",
    payment_method: "stripe",
    refund_amount: 0,
    commission_amount: 79.2,
    external_key: "910:1391",
    source_payload: {
      invoiceId: "910",
      invoiceNumber: "213436756723323",
      invoiceDatePaid: "2026-05-03 14:33:12",
      invoiceTotalAmount: 209.08,
      orderId: "38473e2",
      clientName: "Rayta Islam",
      clientEmail: "rayta@example.com",
      couponCode: "1391",
      paymentMethod: "stripe",
      stripeFee: 9.5,
      allocatedRefundAmount: 0,
      commissionAmount: 79.2,
      hostingItems: [{ description: "Mixed commission test" }],
      allInvoiceItems: [
        { type: "Hosting", description: "ZenFlexible - example.com", amount: 197.76 },
        { type: "PromoHosting", description: "Promotional Code: 1391 - 15%", amount: -20 },
        { type: "Domain", description: "Domain - example.com", amount: 11.3197 },
      ],
    },
  });
});

test("OdooSyncService upserts all sales against configured model", async () => {
  const calls = [];
  const service = new OdooSyncService({
    config: {
      dataDir: makeTempDir(),
      odoo: {
        mode: "jsonrpc_model",
        model: "x_coupon_commission",
        uniqueField: "x_external_key",
        fieldMap: {
          x_external_key: "$externalKey",
          x_coupon_code: "couponCode",
          x_commission_amount: "commissionAmount",
        },
      },
    },
    odoo: {
      isConfigured() {
        return true;
      },
      async upsertByUniqueField(model, uniqueField, uniqueValue, values) {
        calls.push({ model, uniqueField, uniqueValue, values });
        return {
          id: calls.length,
          operation: calls.length === 1 ? "create" : "update",
        };
      },
    },
  });

  const result = await service.syncSales([
    { invoiceId: "910", couponCode: "4010", commissionAmount: 37.82 },
    { invoiceId: "911", couponCode: "4020", commissionAmount: 18.8 },
  ]);

  assert.equal(result.totalSales, 2);
  assert.equal(result.successCount, 2);
  assert.equal(result.createCount, 1);
  assert.equal(result.updateCount, 1);
  assert.equal(result.failedCount, 0);
  assert.deepEqual(calls[0], {
    model: "x_coupon_commission",
    uniqueField: "x_external_key",
    uniqueValue: "910:4010",
    values: {
      x_external_key: "910:4010",
      x_coupon_code: "4010",
      x_commission_amount: 37.82,
    },
  });
});

test("OdooSyncService can push nested HTTP payloads", async () => {
  const calls = [];
  const service = new OdooSyncService({
    config: {
      dataDir: makeTempDir(),
      odoo: {
        mode: "http_json",
      },
    },
    odoo: {
      isConfigured() {
        return true;
      },
      async postJsonPayload(payload) {
        calls.push(payload);
        return { ok: true, id: payload.external_key };
      },
    },
  });

  const result = await service.syncSales([
    {
      invoiceId: "910",
      invoiceNumber: "213436756723323",
      invoiceDatePaid: "2026-05-03 14:33:12",
      invoiceTotalAmount: 209.08,
      orderId: "38473e2",
      clientName: "Rayta Islam",
      clientEmail: "rayta@example.com",
      couponCode: "1391",
      paymentMethod: "stripe",
      stripeFee: 9.5,
      allocatedRefundAmount: 0,
      commissionAmount: 79.2,
      hostingItems: [{ description: "Mixed commission test" }],
      allInvoiceItems: [
        { type: "Hosting", description: "ZenFlexible - example.com", amount: 197.76 },
        { type: "PromoHosting", description: "Promotional Code: 1391 - 15%", amount: -20 },
        { type: "Domain", description: "Domain - example.com", amount: 11.3197 },
      ],
    },
  ]);

  assert.equal(result.mode, "http_json");
  assert.equal(result.successCount, 1);
  assert.equal(result.failedCount, 0);
  assert.equal(calls[0].customer_name, "Rayta Islam");
  assert.equal(calls[0].coupon_code, "1391");
  assert.equal(calls[0].product.length, 2);
  assert.equal(calls[0].product[0].product_ref, "ZenFlexible");
  assert.equal(calls[0].product[1].product_ref, "Domain");
});
