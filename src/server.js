const express = require("express");
const path = require("path");
const appConfig = require("./config");
const { OdooClient, OdooSyncService } = require("./odoo");
const { WhmcsClient } = require("./whmcs");
const { SyncService } = require("./sync");

const app = express();
const whmcs = new WhmcsClient(appConfig.whmcs);
const syncService = new SyncService({ config: appConfig, whmcs });
const odoo = new OdooClient(appConfig.odoo);
const odooSyncService = new OdooSyncService({ config: appConfig, odoo });

function escapeCsvValue(value) {
  const stringValue = String(value ?? "");
  if (/[",\n]/.test(stringValue)) {
    return `"${stringValue.replace(/"/g, '""')}"`;
  }

  return stringValue;
}

function buildSalesCsv(sales) {
  const headers = [
    "order_id",
    "invoice_number",
    "customer_name",
    "client_email",
    "coupon_code",
    "incoming_date",
    "total_amount",
    "stripe_fee",
    "refund_amount",
    "commission_amount",
    "description",
  ];

  const rows = sales.map((sale) => [
    sale.orderId || "",
    sale.invoiceNumber || sale.invoiceId || "",
    sale.clientName || "",
    sale.clientEmail || "",
    sale.couponCode || "",
    sale.invoiceDatePaid || "",
    sale.receivableAmount ?? "",
    sale.stripeFee ?? "",
    sale.allocatedRefundAmount ?? 0,
    sale.commissionAmount ?? "",
    sale.hostingItems.map((item) => item.description).join(" | "),
  ]);

  return [headers, ...rows]
    .map((row) => row.map((value) => escapeCsvValue(value)).join(","))
    .join("\n");
}

async function syncOdooIfEnabled() {
  if (!appConfig.odoo.autoSync || !odoo.isConfigured()) {
    return { skipped: true, reason: "Odoo auto-sync is disabled or not configured." };
  }

  return odooSyncService.syncSales(syncService.getSales());
}

app.use(express.json());
app.use(express.static(path.join(appConfig.projectRoot, "public")));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    configured: whmcs.isConfigured(),
    state: syncService.getState(),
    odoo: {
      configured: odoo.isConfigured(),
      state: odooSyncService.getState(),
    },
  });
});

app.get("/api/sales", (_req, res) => {
  const sales = syncService.getSales();
  const totals = sales.reduce(
    (acc, sale) => {
      acc.hostingAmount += sale.receivableAmount;
      acc.stripeFee += sale.stripeFee;
      acc.refundAmount += sale.allocatedRefundAmount || 0;
      acc.commissionAmount += sale.commissionAmount;
      return acc;
    },
    { hostingAmount: 0, stripeFee: 0, refundAmount: 0, commissionAmount: 0 }
  );

  res.json({
    configured: whmcs.isConfigured(),
    state: syncService.getState(),
    odoo: {
      configured: odoo.isConfigured(),
      state: odooSyncService.getState(),
    },
    totals: {
      hostingAmount: Math.round((totals.hostingAmount + Number.EPSILON) * 100) / 100,
      stripeFee: Math.round((totals.stripeFee + Number.EPSILON) * 100) / 100,
      refundAmount: Math.round((totals.refundAmount + Number.EPSILON) * 100) / 100,
      commissionAmount: Math.round((totals.commissionAmount + Number.EPSILON) * 100) / 100,
    },
    sales,
  });
});

app.get("/api/sales/export.csv", (_req, res) => {
  const sales = syncService.getSales();
  const csv = buildSalesCsv(sales);
  const timestamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename=\"campaign-sales-${timestamp}.csv\"`);
  res.send(csv);
});

app.post("/api/sync", async (_req, res) => {
  try {
    const result = await syncService.syncOnce();
    const odooResult = await syncOdooIfEnabled();
    res.json({ ok: true, result, odooResult });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/odoo/health", (_req, res) => {
  res.json({
    ok: true,
    configured: odoo.isConfigured(),
    model: appConfig.odoo.model,
    uniqueField: appConfig.odoo.uniqueField,
    state: odooSyncService.getState(),
  });
});

app.post("/api/odoo/sync", async (_req, res) => {
  try {
    const result = await odooSyncService.syncSales(syncService.getSales());
    res.json({ ok: true, result });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.use((_req, res) => {
  res.sendFile(path.join(appConfig.projectRoot, "public", "index.html"));
});

async function start() {
  app.listen(appConfig.port, () => {
    console.log(`Dashboard running on http://localhost:${appConfig.port}`);
  });

  if (whmcs.isConfigured()) {
    try {
      await syncService.syncOnce();
      await syncOdooIfEnabled();
    } catch (error) {
      console.error("Initial sync failed:", error.message);
    }

    setInterval(async () => {
      try {
        await syncService.syncOnce();
        await syncOdooIfEnabled();
      } catch (error) {
        console.error("Scheduled sync failed:", error.message);
      }
    }, appConfig.whmcs.pollIntervalMs);
  } else {
    console.log("WHMCS credentials not configured. Add them to .env to enable syncing.");
  }
}

start();
