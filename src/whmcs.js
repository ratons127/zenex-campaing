function normalizeArray(value, nestedKey) {
  if (!value) {
    return [];
  }

  const data = nestedKey ? value[nestedKey] : value;
  if (!data) {
    return [];
  }

  return Array.isArray(data) ? data : [data];
}

class WhmcsClient {
  constructor({ apiUrl, identifier, secret }) {
    this.apiUrl = apiUrl;
    this.identifier = identifier;
    this.secret = secret;
  }

  isConfigured() {
    return Boolean(this.apiUrl && this.identifier && this.secret);
  }

  async call(action, params = {}) {
    if (!this.isConfigured()) {
      throw new Error("WHMCS API credentials are not configured.");
    }

    const body = new URLSearchParams({
      action,
      identifier: this.identifier,
      secret: this.secret,
      responsetype: "json",
      ...params,
    });

    const response = await fetch(this.apiUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });

    const rawText = await response.text();
    let payload = null;

    try {
      payload = rawText ? JSON.parse(rawText) : null;
    } catch (_error) {
      payload = null;
    }

    if (!response.ok) {
      const message =
        payload?.message ||
        rawText ||
        `WHMCS API request failed with status ${response.status}.`;
      throw new Error(message);
    }

    if (payload.result !== "success") {
      throw new Error(payload.message || `WHMCS action ${action} failed.`);
    }

    return payload;
  }

  async getRecentInvoices(limitnum) {
    const payload = await this.call("GetInvoices", {
      status: "Paid",
      orderby: "id",
      order: "desc",
      limitstart: 0,
      limitnum,
    });

    return normalizeArray(payload.invoices, "invoice");
  }

  async getInvoice(invoiceId) {
    return this.call("GetInvoice", { invoiceid: invoiceId });
  }

  async getRecentOrders(limitnum) {
    const payload = await this.call("GetOrders", {
      limitstart: 0,
      limitnum,
    });

    return normalizeArray(payload.orders, "order");
  }

  async getTransactions(invoiceId) {
    const payload = await this.call("GetTransactions", {
      invoiceid: invoiceId,
    });

    return normalizeArray(payload.transactions, "transaction");
  }

  async getClientProduct(serviceId) {
    const payload = await this.call("GetClientsProducts", {
      serviceid: serviceId,
    });

    return normalizeArray(payload.products, "product")[0] || null;
  }
}

module.exports = { WhmcsClient, normalizeArray };
