function formatMoney(amount, prefix = "$", suffix = "USD") {
  return `${prefix}${Number(amount || 0).toFixed(2)} ${suffix}`.trim();
}

function formatDateTime(value) {
  if (!value) {
    return "-";
  }

  const date = new Date(value.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function renderStats(data) {
  const stats = [
    { label: "Sales Rows", value: data.sales.length },
    { label: "Hosting Revenue", value: formatMoney(data.totals.hostingAmount) },
    { label: "Stripe Fees", value: formatMoney(data.totals.stripeFee) },
    { label: "Refunds", value: formatMoney(data.totals.refundAmount) },
    { label: "Commission Total", value: formatMoney(data.totals.commissionAmount) },
  ];

  document.getElementById("stats").innerHTML = stats
    .map(
      (stat) => `
        <article class="stat-card">
          <span>${stat.label}</span>
          <strong>${stat.value}</strong>
        </article>
      `
    )
    .join("");
}

function renderSales(data) {
  const tbody = document.getElementById("salesTableBody");
  if (data.sales.length === 0) {
    tbody.innerHTML = `<tr><td colspan="11" class="empty">No hosting-only coupon sales found yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = data.sales
    .map((sale) => {
      const couponLabel = sale.couponCode || "-";
      const descriptions = sale.hostingItems
        .map((item) => `${item.description}`)
        .join("<br>");

      return `
        <tr>
          <td data-label="order_id">${sale.orderId || "-"}</td>
          <td data-label="invoice_number">${sale.invoiceNumber || sale.invoiceId || "-"}</td>
          <td data-label="customer_name">${sale.clientName || "-"}</td>
          <td data-label="client_email">${sale.clientEmail || "-"}</td>
          <td data-label="coupon_code">${couponLabel}</td>
          <td data-label="incoming-date">${formatDateTime(sale.invoiceDatePaid)}</td>
          <td data-label="total_amount">${formatMoney(sale.receivableAmount, sale.currencyPrefix, sale.currencySuffix)}</td>
          <td data-label="stripe_fee">${formatMoney(sale.stripeFee, sale.currencyPrefix, sale.currencySuffix)}</td>
          <td data-label="refund_amount">${formatMoney(sale.allocatedRefundAmount, sale.currencyPrefix, sale.currencySuffix)}</td>
          <td data-label="commission_amount">${formatMoney(sale.commissionAmount, sale.currencyPrefix, sale.currencySuffix)}</td>
          <td data-label="description">${descriptions || "-"}</td>
        </tr>
      `;
    })
    .join("");
}

function renderStatus(data) {
  const node = document.getElementById("syncStatus");
  const { configured, state } = data;

  if (!configured) {
    node.className = "status-pill error";
    node.textContent = "Add WHMCS credentials in .env";
    return;
  }

  if (state.isRunning) {
    node.className = "status-pill";
    node.textContent = "Sync running...";
    return;
  }

  if (state.lastError) {
    node.className = "status-pill error";
    node.textContent = `Sync error: ${state.lastError}`;
    return;
  }

  node.className = "status-pill";
  node.textContent = state.lastSuccessAt
    ? `Last sync ${formatDateTime(state.lastSuccessAt)}`
    : "Waiting for first sync";
}

async function loadSales() {
  const response = await fetch("/api/sales");
  const data = await response.json();
  renderStats(data);
  renderSales(data);
  renderStatus(data);
}

async function runSync() {
  const button = document.getElementById("syncButton");
  button.disabled = true;
  button.textContent = "Syncing...";

  try {
    const response = await fetch("/api/sync", { method: "POST" });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data.error || "Sync failed.");
    }
    await loadSales();
  } catch (error) {
    const node = document.getElementById("syncStatus");
    node.className = "status-pill error";
    node.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Run sync now";
  }
}

document.getElementById("syncButton").addEventListener("click", runSync);
loadSales();
setInterval(loadSales, 15000);
