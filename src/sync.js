const path = require("path");
const { JsonStore } = require("./storage");
const { computeCommission, roundMoney, toNumber } = require("./commission");

class SyncService {
  constructor({ config, whmcs }) {
    this.config = config;
    this.whmcs = whmcs;
    this.stateStore = new JsonStore(path.join(config.dataDir, "state.json"), {
      processedInvoiceIds: [],
      lastRunAt: null,
      lastSuccessAt: null,
      lastError: null,
      syncCount: 0,
    });
    this.salesStore = new JsonStore(path.join(config.dataDir, "sales.json"), {
      sales: [],
    });
    this.serviceCache = new Map();
    this.isRunning = false;
  }

  getState() {
    return {
      ...this.stateStore.data,
      isRunning: this.isRunning,
    };
  }

  getSales() {
    return this.salesStore.data.sales
      .slice()
      .sort((a, b) => new Date(b.invoiceDatePaid || 0) - new Date(a.invoiceDatePaid || 0));
  }

  isInsideCampaignWindow(dateValue) {
    if (!this.config.campaignStartDate) {
      return true;
    }

    const paidAt = new Date(String(dateValue || "").replace(" ", "T"));
    if (Number.isNaN(paidAt.getTime())) {
      return false;
    }

    const start = new Date(`${this.config.campaignStartDate}T00:00:00`);
    const end = new Date(start);
    end.setDate(end.getDate() + this.config.campaignDurationDays);
    end.setHours(23, 59, 59, 999);

    return paidAt >= start && paidAt <= end;
  }

  isAllowedHostingGroup(groupName) {
    return this.config.hostingGroupNames.some(
      (allowed) => allowed.toLowerCase() === String(groupName || "").toLowerCase()
    );
  }

  isAllowedHostingProduct(productName) {
    if (!this.config.hostingProductNames.length) {
      return true;
    }

    return this.config.hostingProductNames.some(
      (allowed) => allowed.toLowerCase() === String(productName || "").toLowerCase()
    );
  }

  getCommissionRateForProducts(productNames) {
    const normalizedNames = productNames.map((name) => String(name || "").toLowerCase());
    const hasLowCommissionProduct = this.config.lowCommissionProductNames.some((productName) =>
      normalizedNames.includes(productName.toLowerCase())
    );

    return hasLowCommissionProduct ? this.config.lowCommissionRate : this.config.commissionRate;
  }

  isHostingInvoiceItem(item) {
    return String(item.type || "").toLowerCase() === "hosting";
  }

  async getServiceDetails(serviceId) {
    if (!serviceId) {
      return null;
    }

    if (this.serviceCache.has(serviceId)) {
      return this.serviceCache.get(serviceId);
    }

    const service = await this.whmcs.getClientProduct(serviceId);
    this.serviceCache.set(serviceId, service);
    return service;
  }

  async isAllowedHostingItem(item) {
    if (!this.isHostingInvoiceItem(item)) {
      return false;
    }

    const service = await this.getServiceDetails(item.relid);
    if (!service) {
      return false;
    }

    if (this.isAllowedHostingGroup(service.groupname) && this.isAllowedHostingProduct(service.name)) {
      return true;
    }

    return false;
  }

  calculateAllocatedRefundAmount({ invoiceTotal, eligibleGrossAmount, refundAmount }) {
    if (refundAmount <= 0 || eligibleGrossAmount <= 0) {
      return 0;
    }

    const normalizedInvoiceTotal = roundMoney(toNumber(invoiceTotal));
    if (normalizedInvoiceTotal <= 0) {
      return roundMoney(Math.min(refundAmount, eligibleGrossAmount));
    }

    const allocationRatio = Math.min(1, eligibleGrossAmount / normalizedInvoiceTotal);
    return roundMoney(Math.min(refundAmount * allocationRatio, eligibleGrossAmount));
  }

  async createSaleRecord(invoice, invoiceSummary, orderMap, existingSale = null) {
    const items = Array.isArray(invoice.items?.item)
      ? invoice.items.item
      : invoice.items?.item
        ? [invoice.items.item]
        : [];

    const allowedItems = [];
    const allowedProductNames = [];
    const discountItems = [];
    for (const item of items) {
      if (await this.isAllowedHostingItem(item)) {
        allowedItems.push(item);
        const service = await this.getServiceDetails(item.relid);
        if (service?.name) {
          allowedProductNames.push(service.name);
        }
      }
    }

    if (allowedItems.length === 0) {
      return null;
    }

    if (!this.isInsideCampaignWindow(invoice.datepaid || invoice.date)) {
      return null;
    }

    for (const item of items) {
      const itemType = String(item.type || "").toLowerCase();
      const matchesHostingService = allowedItems.some(
        (hostingItem) => String(hostingItem.relid || "") === String(item.relid || "")
      );

      if (matchesHostingService && itemType === "promohosting") {
        discountItems.push(item);
      }
    }

    const hostingBaseAmount = roundMoney(
      allowedItems.reduce((sum, item) => sum + toNumber(item.amount), 0)
    );
    const couponDiscountAmount = roundMoney(
      Math.abs(discountItems.reduce((sum, item) => sum + toNumber(item.amount), 0))
    );
    const hostingNetAmount = roundMoney(hostingBaseAmount - couponDiscountAmount);
    const taxRate = toNumber(invoice.taxrate || 0);
    const hostingTaxAmount = roundMoney(hostingNetAmount * (taxRate / 100));
    const grossReceivableAmount = roundMoney(hostingNetAmount + hostingTaxAmount);
    const commissionRate = this.getCommissionRateForProducts(allowedProductNames);

    const transactions = await this.whmcs.getTransactions(invoice.invoiceid);
    const stripeTransaction = transactions.find(
      (transaction) =>
        String(transaction.gateway || "").toLowerCase().includes("stripe") &&
        toNumber(transaction.amountin || 0) > 0
    );
    const stripeFee = roundMoney(toNumber(stripeTransaction?.fees || 0));
    const refundAmount = roundMoney(
      transactions.reduce((sum, transaction) => sum + toNumber(transaction.amountout || 0), 0)
    );
    const allocatedRefundAmount = this.calculateAllocatedRefundAmount({
      invoiceTotal: invoice.total,
      eligibleGrossAmount: grossReceivableAmount,
      refundAmount,
    });
    const receivableAmountBeforeRefund = roundMoney(grossReceivableAmount - stripeFee);
    const receivableAmount = roundMoney(
      Math.max(0, grossReceivableAmount - allocatedRefundAmount - stripeFee)
    );

    const order = orderMap.get(String(invoice.invoiceid));
    const couponCode = order?.promocode || existingSale?.couponCode || "";
    if (!couponCode) {
      return null;
    }

    const clientName = [invoiceSummary.firstname, invoiceSummary.lastname]
      .filter(Boolean)
      .join(" ")
      .trim();

    return {
      invoiceId: String(invoice.invoiceid),
      invoiceNumber: invoice.invoicenum || "",
      invoiceDate: invoice.date || "",
      invoiceDatePaid: invoice.datepaid || "",
      invoiceTotalAmount: roundMoney(toNumber(invoice.total || 0)),
      couponCode,
      clientId: String(invoice.userid || ""),
      clientName,
      clientEmail: invoiceSummary.email || "",
      paymentMethod: invoice.paymentmethod || order?.paymentmethod || existingSale?.paymentMethod || "",
      currencyPrefix: invoice.currencyprefix || "$",
      currencySuffix: invoice.currencysuffix || "USD",
      hostingAmount: hostingBaseAmount,
      couponDiscountAmount,
      hostingTaxAmount,
      grossReceivableAmount,
      receivableAmountBeforeRefund,
      refundAmount,
      allocatedRefundAmount,
      receivableAmount,
      stripeFee,
      commissionRate,
      commissionAmount: computeCommission(receivableAmount, commissionRate),
      orderId: order?.id ? String(order.id) : existingSale?.orderId || "",
      transactionId: stripeTransaction?.transid || "",
      allInvoiceItems: items.map((item) => ({
        type: item.type,
        relid: item.relid,
        description: item.description,
        amount: roundMoney(toNumber(item.amount)),
      })),
      hostingItems: allowedItems.map((item) => ({
        type: item.type,
        relid: item.relid,
        description: item.description,
        amount: roundMoney(toNumber(item.amount)),
      })),
      hostingProductNames: allowedProductNames,
      discountItems: discountItems.map((item) => ({
        type: item.type,
        relid: item.relid,
        description: item.description,
        amount: roundMoney(toNumber(item.amount)),
      })),
      createdAt: existingSale?.createdAt || new Date().toISOString(),
    };
  }

  mergeSaleRecord(record) {
    const existingIndex = this.salesStore.data.sales.findIndex(
      (sale) => sale.invoiceId === record.invoiceId
    );

    if (existingIndex >= 0) {
      this.salesStore.data.sales[existingIndex] = record;
    } else {
      this.salesStore.data.sales.push(record);
    }
  }

  async syncOnce() {
    if (this.isRunning) {
      return { skipped: true, reason: "Sync already running." };
    }

    this.isRunning = true;
    this.stateStore.data.lastRunAt = new Date().toISOString();
    this.stateStore.data.lastError = null;
    this.stateStore.save();

    try {
      const orders = await this.whmcs.getRecentOrders(this.config.whmcs.lookbackInvoices);
      const orderMap = new Map(
        orders
          .filter((order) => order.invoiceid)
          .map((order) => [String(order.invoiceid), order])
      );

      const invoices = await this.whmcs.getRecentInvoices(this.config.whmcs.lookbackInvoices);
      let processedCount = 0;

      for (const invoiceSummary of invoices) {
        const invoiceId = String(invoiceSummary.id || invoiceSummary.invoiceid);
        const existingSale =
          this.salesStore.data.sales.find((sale) => sale.invoiceId === invoiceId) || null;
        const hasExistingSale = Boolean(existingSale);
        const alreadyProcessed = this.stateStore.data.processedInvoiceIds.includes(invoiceId);

        if (alreadyProcessed && !hasExistingSale) {
          continue;
        }

        const invoice = await this.whmcs.getInvoice(invoiceId);
        const record = await this.createSaleRecord(invoice, invoiceSummary, orderMap, existingSale);

        if (!alreadyProcessed) {
          this.stateStore.data.processedInvoiceIds.push(invoiceId);
        }

        if (record) {
          this.mergeSaleRecord(record);
          processedCount += 1;
        }
      }

      this.stateStore.data.syncCount += 1;
      this.stateStore.data.lastSuccessAt = new Date().toISOString();
      this.stateStore.data.lastError = null;
      this.salesStore.save();
      this.stateStore.save();

      return {
        skipped: false,
        processedCount,
        seenInvoices: invoices.length,
        salesCount: this.salesStore.data.sales.length,
      };
    } catch (error) {
      this.stateStore.data.lastError = error.message;
      this.stateStore.save();
      throw error;
    } finally {
      this.isRunning = false;
    }
  }
}

module.exports = { SyncService };
